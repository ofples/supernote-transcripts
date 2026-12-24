import { diagramBlock, validPromptFileSnapshot, validTranscriptDiagram } from "./prompt-diagram-contracts.mjs";
import {
  diagramCacheKey, runDiagramGeneration, validateDiagramRegions, type DiagramImageProvider,
  type DiagramJob, type DiagramRegion,
} from "./diagrams";
import { cropDiagram } from "./diagrams";
import type { PromptFileSnapshot, TranscriptDiagram } from "./types";

const HASH = /^[a-f0-9]{64}$/i;
const SAFE_FOLDER = (path: string) => !path.startsWith("/") && !path.includes("\\") && !/[\u0000-\u001f\u007f]/.test(path) &&
  path.split("/").every(part => !!part && part !== "." && part !== ".." && !part.startsWith("."));

export class DiagramWorkflowError extends Error {
  readonly issue: string;
  constructor(message: string) { super(message); this.name = "DiagramWorkflowError"; this.issue = message; }
}

export interface DiagramWorkflowStore {
  diagramJobs?: Record<string, DiagramJob & { prompt?: PromptFileSnapshot }>;
}
export interface DiagramWorkflowHost {
  store: DiagramWorkflowStore;
  readAttachment(path: string): Promise<Uint8Array | undefined>;
  writeAttachment(path: string, bytes: Uint8Array, mime: "image/png" | "image/webp"): Promise<void>;
  saveState(): Promise<void>;
  crop?: typeof cropDiagram;
  provider?: DiagramImageProvider;
  now?: () => number;
  localDay?: (timestamp: number) => string;
}
export interface DiagramExtractInput {
  pageId: string; fingerprint: string; sourceId: string; regions: unknown;
  renderedDataUrl: string; outputPath: string; attachmentsFolder: string; text: string;
}
export interface DiagramGenerateSettings { endpoint: string; model: string; dailyLimit: number; }
export interface DiagramGenerateOptions {
  promptSnapshot: PromptFileSnapshot; settings: DiagramGenerateSettings;
  preferGenerated?: boolean; explicitRetry?: boolean;
}
export interface DiagramRecropInput { renderedDataUrl: string; bounds: DiagramRegion["bounds"]; }

function digest(bytes: Uint8Array | string): Promise<string> {
  const value = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return crypto.subtle.digest("SHA-256", value as BufferSource).then(buffer =>
    [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, "0")).join(""));
}
function bytesFromDataUrl(value: string): { bytes: Uint8Array; mime: "image/png" } {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/i.exec(value);
  if (!match) throw new DiagramWorkflowError("Diagram crops must be saved as PNG images.");
  if (match[1].length > 44_800_000) throw new DiagramWorkflowError("Diagram crop exceeds the safe size limit.");
  const binary = atob(match[1]);
  if (binary.length > 32 * 1024 * 1024) throw new DiagramWorkflowError("Diagram crop exceeds the safe size limit.");
  return { bytes: Uint8Array.from(binary, c => c.charCodeAt(0)), mime: "image/png" };
}
function toDataUrl(bytes: Uint8Array, path: string): string {
  const mime = /\.webp$/i.test(path) ? "image/webp" : "image/png";
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(binary)}`;
}
function isImageBytes(bytes: Uint8Array | undefined, path: string): bytes is Uint8Array {
  if (!bytes?.length) return false;
  if (/\.png$/i.test(path)) return bytes.length >= 33 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
  if (/\.webp$/i.test(path)) return bytes.length >= 16 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP" &&
    ["VP8 ", "VP8L", "VP8X"].includes(String.fromCharCode(...bytes.subarray(12, 16)));
  return false;
}
function localDayDefault(timestamp: number) {
  const d = new Date(timestamp);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function validPrompt(prompt: PromptFileSnapshot) {
  return validPromptFileSnapshot(prompt);
}
function validEndpoint(endpoint: string) {
  if (typeof endpoint !== "string" || endpoint.length > 500 || endpoint.includes("?") || endpoint.includes("#")) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.username && !url.password && !!url.hostname;
  } catch { return false; }
}

export function createDiagramWorkflow(host: DiagramWorkflowHost) {
  const now = host.now ?? Date.now;
  const dayKey = host.localDay ?? localDayDefault;
  const crop = host.crop ?? cropDiagram;
  const jobs = () => host.store.diagramJobs ?? (host.store.diagramJobs = {});
  const persistJob = async (job: DiagramJob, prompt?: PromptFileSnapshot) => {
    jobs()[job.cacheKey] = prompt ? { ...job, prompt } : job;
    await host.saveState();
  };
  const writeCollisionSafe = async (path: string, bytes: Uint8Array, mime: "image/png" | "image/webp") => {
    const existing = await host.readAttachment(path);
    if (existing) {
      if (existing.length === bytes.length && (await digest(existing)) === (await digest(bytes))) return;
      throw new DiagramWorkflowError(`Diagram attachment path collision at ${path}.`);
    }
    await host.writeAttachment(path, bytes, mime);
    const written = await host.readAttachment(path);
    if (!written || written.length !== bytes.length || (await digest(written)) !== (await digest(bytes)))
      throw new DiagramWorkflowError(`Could not verify saved diagram attachment ${path}.`);
  };

  async function extract(input: DiagramExtractInput): Promise<{ text: string; diagrams: TranscriptDiagram[] }> {
    const regions = validateDiagramRegions(input.regions);
    if (!regions.length) return { text: input.text, diagrams: [] };
    if (!input.pageId || !input.fingerprint || !input.sourceId || typeof input.text !== "string" || !input.outputPath ||
        !SAFE_FOLDER(input.outputPath) || !SAFE_FOLDER(input.attachmentsFolder))
      throw new DiagramWorkflowError("Diagram extraction is missing a valid page, source, or vault path.");
    const tokens = [...input.text.matchAll(/\{\{diagram:([^{}]+)\}\}/g)].map(m => m[1]);
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    const regionIds = new Set(regions.map(r => r.id));
    if (tokens.some(id => !regionIds.has(id)) || regions.some(r => counts.get(r.id) !== 1))
      throw new DiagramWorkflowError("Diagram markers must match each detected region exactly once. Transcription text was not changed.");

    const records: TranscriptDiagram[] = [];
    for (const region of regions) {
      const cropDataUrl = await crop(input.renderedDataUrl, region.bounds);
      const { bytes, mime } = bytesFromDataUrl(cropDataUrl);
      const identity = await digest(`${input.sourceId}\n${input.pageId}\n${input.fingerprint}\n${region.id}\n${await digest(bytes)}`);
      const path = `${input.attachmentsFolder.replace(/\/$/, "")}/diagram-${identity.slice(0, 24)}.png`;
      await writeCollisionSafe(path, bytes, mime);
      records.push({ id: region.id, pageId: input.pageId, fingerprint: input.fingerprint,
        bounds: [...region.bounds] as [number, number, number, number], originalPath: path, originalHash: await digest(bytes), selected: "original" });
    }
    const byId = new Map(records.map(record => [record.id, record]));
    const text = input.text.replace(/\{\{diagram:([^{}]+)\}\}/g, (_whole, id: string) => diagramBlock(byId.get(id)!, input.outputPath));
    return { text, diagrams: records };
  }

  async function recrop(record: TranscriptDiagram, input: DiagramRecropInput): Promise<TranscriptDiagram> {
    if (!validTranscriptDiagram(record)) throw new DiagramWorkflowError("The diagram record is invalid or no longer matches its page.");
    const [x, y, w, h] = input.bounds;
    if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1 || y + h > 1)
      throw new DiagramWorkflowError("Diagram bounds must be normalized and inside the rendered page.");
    if (!SAFE_FOLDER(record.originalPath) || !/\.png$/i.test(record.originalPath))
      throw new DiagramWorkflowError("The original diagram crop path is invalid.");
    const cropDataUrl = await crop(input.renderedDataUrl, input.bounds);
    const { bytes, mime } = bytesFromDataUrl(cropDataUrl);
    const pathParts = record.originalPath.split("/");
    pathParts[pathParts.length - 1] = `diagram-${(await digest(`${record.pageId}\n${record.fingerprint}\n${record.id}\n${await digest(bytes)}`)).slice(0, 24)}.png`;
    const path = pathParts.join("/");
    await writeCollisionSafe(path, bytes, mime);
    return { ...record, bounds: [...input.bounds], originalPath: path, originalHash: await digest(bytes), generatedPath: undefined, selected: "original", jobId: undefined, issue: undefined, generationPending: undefined };
  }

  async function generate(record: TranscriptDiagram, options: DiagramGenerateOptions): Promise<TranscriptDiagram> {
    const candidate = await generateCandidate(record, options);
    // A failed replacement must not orphan the previous attachment's verification record.
    if (candidate.issue && record.generatedPath) return { ...record, issue: candidate.issue };
    return candidate;
  }

  async function generateCandidate(record: TranscriptDiagram, options: DiagramGenerateOptions): Promise<TranscriptDiagram> {
    const { promptSnapshot: prompt, settings } = options;
    const base = { ...record, selected: "original" as const, generationPending:undefined };
    if (!validTranscriptDiagram(record)) return { ...base, issue: "The diagram record is invalid or no longer matches its page." };
    if (record.issue && !record.generationPending && !options.explicitRetry) return { ...base, issue: record.issue };
    if (settings.dailyLimit < 0 || settings.dailyLimit > 1000 || !Number.isSafeInteger(settings.dailyLimit) || !settings.model || settings.model.length > 120 ||
        !validEndpoint(settings.endpoint))
      return { ...base, issue: "Diagram generation settings are invalid." };
    if (!validPrompt(prompt) || await digest(prompt.text) !== prompt.hash.toLowerCase())
      return { ...base, issue: "The diagram prompt snapshot is invalid." };
    const cropBytes = await host.readAttachment(record.originalPath);
    if (!isImageBytes(cropBytes, record.originalPath) || cropBytes.length > 32 * 1024 * 1024) return { ...base, issue: "The saved original diagram crop is missing, invalid, or too large." };
    if (record.originalHash && await digest(cropBytes) !== record.originalHash)
      return { ...base, issue: "The saved original diagram crop changed. Review the crop before generating again." };
    const cacheOptions = { endpoint: settings.endpoint };
    const key = await diagramCacheKey(cropBytes, prompt.text, settings.model, cacheOptions);
    const timestamp = now();
    const allJobs = jobs();
    const previous = allJobs[key.key];
    const manifests = Object.values(allJobs).filter(job => job.cacheKey === key.key && job.generatedPath && job.generatedHash);
    const cachedAsset = (await Promise.all(manifests.map(async job => {
      const path = job.generatedPath!, bytes = await host.readAttachment(path);
      return SAFE_FOLDER(path) && isImageBytes(bytes, path) && await digest(bytes) === job.generatedHash
        ? { path, bytes, hash: job.generatedHash! } : undefined;
    }))).find(Boolean);
    const day = dayKey(timestamp);
    const dailyCount = Object.values(allJobs).reduce((sum, job) => sum + (job.attempts ?? []).filter(attempt => dayKey(Date.parse(attempt.startedAt)) === day).length, 0);
    if (dailyCount >= settings.dailyLimit && !cachedAsset)
      return { ...base, jobId: key.key, generationPending:true, issue: `Daily image generation limit reached (${settings.dailyLimit}). Update after the limit resets or is changed.` };
    if (!host.provider && !cachedAsset) return { ...base, jobId: key.key, generationPending:true, issue: "Image generation is not configured. Add an API key and choose Update." };

    const cropPath = record.originalPath;
    const storage = {
      getCached: async (cacheKey: string) => {
        for (const job of Object.values(jobs()).filter(value => value.cacheKey === cacheKey && value.generatedPath && value.generatedHash)) {
          const path = job.generatedPath!, bytes = await host.readAttachment(path);
          if (SAFE_FOLDER(path) && isImageBytes(bytes, path) && await digest(bytes) === job.generatedHash)
            return { path, bytes, hash: job.generatedHash! };
        }
        return undefined;
      },
      saveJob: (job: DiagramJob) => persistJob(job, prompt),
      saveAttachment: async (path: string, bytes: Uint8Array, mime: string) => {
        if (!SAFE_FOLDER(path) || !/\.(png|webp)$/i.test(path) || !isImageBytes(bytes, path))
          throw new DiagramWorkflowError("Generated diagram file failed image or path validation.");
        await writeCollisionSafe(path, bytes, mime as "image/png" | "image/webp");
      },
    };
    const dataUrl = toDataUrl(cropBytes, cropPath);
    const job: DiagramJob = previous ?? { id: key.key, status: "pending", cropPath, originalPath: cropPath,
      cacheKey: key.key, promptHash: key.promptHash, model: settings.model, options: cacheOptions, updatedAt: timestamp,
      createdAt: new Date(timestamp).toISOString() };
    let generated: DiagramJob;
    try {
      generated = await runDiagramGeneration({ job, cropDataUrl: dataUrl, prompt: prompt.text, storage,
        provider: host.provider ?? { generate: async () => { throw new Error("Image generation is not configured."); } },
        clock: now, allowManualRetry: options.explicitRetry });
    } catch (error) {
      return { ...base, jobId: key.key, issue: error instanceof Error ? error.message : String(error) };
    }
    if (generated.status !== "complete" || !generated.outputPath) return { ...base, jobId: key.key, issue: generated.issue ?? "Diagram generation did not complete." };
    return { ...base, generatedPath: generated.outputPath, selected: options.preferGenerated ? "generated" : "original", jobId: key.key, issue: undefined };
  }

  return { extract, generate, recrop };
}
