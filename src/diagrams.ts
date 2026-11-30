/** Host-independent diagram extraction and generation primitives. */
import { ordinaryVaultPath } from "./prompt-diagram-contracts.mjs";
export type DiagramBounds = readonly [number, number, number, number];
export interface DiagramRegion { id: string; bounds: DiagramBounds; anchor?: string; }
export type DiagramJobStatus = "pending" | "calling" | "manual_retry" | "complete" | "failed";
export interface DiagramAttempt { startedAt: string; status: "calling" | "complete" | "uncertain" | "failed"; }
export interface DiagramJob {
  id: string; status: DiagramJobStatus; cropPath: string; originalPath: string;
  cacheKey: string; promptHash: string; model: string; options?: Record<string, unknown>;
  generatedPath?: string; outputPath?: string; generatedHash?: string; issue?: string; updatedAt: number; createdAt: string;
  attempts?: DiagramAttempt[];
}

const SHA256 = /^[a-f0-9]{64}$/i;
export function validateDiagramRegions(value: unknown): DiagramRegion[] {
  if (!Array.isArray(value)) throw new Error("Diagram regions must be an array.");
  if (value.length > 20) throw new Error("A transcription can contain at most 20 diagram regions.");
  const ids = new Set<string>();
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`Diagram region ${index + 1} is invalid.`);
    const region = entry as Record<string, unknown>;
    if (typeof region.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(region.id) || ids.has(region.id))
      throw new Error(`Diagram region ${index + 1} has an invalid or duplicate id.`);
    if (!Array.isArray(region.bounds) || region.bounds.length !== 4 ||
        region.bounds.some(n => typeof n !== "number" || !Number.isFinite(n)))
      throw new Error(`Diagram region ${region.id} has invalid bounds.`);
    const [x, y, w, h] = region.bounds as number[];
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1 || y + h > 1)
      throw new Error(`Diagram region ${region.id} is outside the page.`);
    if (region.anchor !== undefined && (typeof region.anchor !== "string" || region.anchor.length > 120))
      throw new Error(`Diagram region ${region.id} has an invalid anchor.`);
    ids.add(region.id);
    return { id: region.id, bounds: [x, y, w, h], ...(typeof region.anchor === "string" ? { anchor: region.anchor } : {}) };
  });
}

async function sha256(bytes: Uint8Array | string): Promise<string> {
  const input = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const digest = await crypto.subtle.digest("SHA-256", input as BufferSource);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}
export async function diagramCacheKey(crop: Uint8Array | string, prompt: string, model: string, options: Record<string, unknown> = {}) {
  const cropHash = await sha256(crop);
  const promptHash = await sha256(prompt);
  const optionsHash = await sha256(stableJson(options));
  return { key: await sha256(`${cropHash}:${promptHash}:${model}:${optionsHash}`), cropHash, promptHash };
}
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value as object).sort().map(k => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export interface CropOptions { padding?: number; maxPixels?: number; maxEdge?: number; }
/** Crop a rendered image to normalized [x,y,width,height] bounds plus a small page-clamped margin. */
export async function cropDiagram(dataURL: string, bounds: DiagramBounds, options: CropOptions = {}): Promise<string> {
  const [x, y, w, h] = bounds;
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1 || y + h > 1)
    throw new Error("Diagram bounds must be normalized and inside the image.");
  if (!/^data:image\/(png|jpeg|webp);base64,/i.test(dataURL)) throw new Error("Diagram source must be a PNG, JPEG, or WebP data URL.");
  const blob = await (await fetch(dataURL)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const sw = bitmap.width, sh = bitmap.height;
    if (!sw || !sh || sw * sh > 50_000_000) throw new Error("Diagram source image exceeds the safe pixel limit.");
    const pad = Math.max(0, Math.min(0.12, options.padding ?? 0.025));
    const px = pad * Math.max(w * sw, h * sh);
    const left = Math.max(0, Math.floor(x * sw - px)), top = Math.max(0, Math.floor(y * sh - px));
    const right = Math.min(sw, Math.ceil((x + w) * sw + px)), bottom = Math.min(sh, Math.ceil((y + h) * sh + px));
    const scale = Math.min(1, (options.maxEdge ?? 4096) / Math.max(right - left, bottom - top),
      Math.sqrt((options.maxPixels ?? 16_000_000) / ((right - left) * (bottom - top))));
    const cw = Math.max(1, Math.floor((right - left) * scale)), ch = Math.max(1, Math.floor((bottom - top) * scale));
    const canvas = document.createElement("canvas"); canvas.width = cw; canvas.height = ch;
    try {
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("Canvas image cropping is unavailable.");
      ctx.fillStyle = "white"; ctx.fillRect(0, 0, cw, ch);
      // createImageBitmap applies embedded orientation; use its displayed dimensions so bounds match render output.
      ctx.drawImage(bitmap, left, top, right - left, bottom - top, 0, 0, cw, ch);
      return canvas.toDataURL("image/png");
    } finally { canvas.width = canvas.height = 0; }
  } finally { bitmap.close(); }
}

export interface DiagramGenerationStorage {
  getCached(key: string): Promise<{ path: string; bytes: Uint8Array; hash: string } | undefined>;
  saveJob(job: DiagramJob): Promise<void>;
  saveAttachment(path: string, bytes: Uint8Array, mime: string): Promise<void>;
}
export interface DiagramImageProvider {
  generate(input: { cropDataUrl: string; prompt: string; model: string; options?: Record<string, unknown> }): Promise<{ bytes: Uint8Array; mime: "image/png" | "image/webp" }>;
}
/** Persists a durable intent before the paid call. A crash/ambiguous result is never retried automatically. */
export async function runDiagramGeneration(input: {
  job: DiagramJob; cropDataUrl: string; prompt: string; storage: DiagramGenerationStorage;
  provider: DiagramImageProvider; clock?: () => number; allowManualRetry?: boolean;
}): Promise<DiagramJob> {
  const { job, cropDataUrl, prompt, storage, provider } = input;
  const clock = input.clock ?? Date.now;
  const cached = await storage.getCached(job.cacheKey);
  if (cached && cached.hash === await sha256(cached.bytes)) {
    const done = { ...job, status: "complete" as const, generatedPath: cached.path, outputPath: cached.path, generatedHash: cached.hash, updatedAt: clock(), issue: undefined };
    await storage.saveJob(done); return done;
  }
  if ((job.status === "calling" || job.status === "manual_retry" || job.status === "failed" || job.status === "complete") && !input.allowManualRetry)
    throw new Error("This diagram call may already have been billed. Confirm before manually retrying.");
  if ((job.attempts?.length ?? 0) >= 50) throw new Error("This diagram reached the 50-attempt safety limit. Manual review is required.");
  const attempts = [...(job.attempts ?? []), { startedAt: new Date(clock()).toISOString(), status: "calling" as const }];
  const intent = { ...job, status: "calling" as const, updatedAt: clock(), issue: undefined, attempts };
  await storage.saveJob(intent);
  let result: { bytes: Uint8Array; mime: "image/png" | "image/webp" };
  try { result = await provider.generate({ cropDataUrl, prompt, model: job.model, options: job.options }); }
  catch (error) {
    const uncertain = { ...intent, status: "manual_retry" as const, issue: issueText(error), updatedAt: clock(), attempts: attempts.map((a,i)=>i===attempts.length-1?{...a,status:"uncertain" as const}:a) };
    await storage.saveJob(uncertain); return uncertain;
  }
  if (!(result.bytes instanceof Uint8Array) || !result.bytes.length || !["image/png", "image/webp"].includes(result.mime)) {
    const failed = { ...intent, status: "failed" as const, issue: "The image provider returned an unsupported image.", updatedAt: clock() };
    await storage.saveJob(failed); return failed;
  }
  // Path comes from the host/job, never model output. Original path is untouched.
  const generatedPath = `${job.originalPath.replace(/\.[^./\\]+$/, "")}-diagram-${job.cacheKey.slice(0,16)}-${String(attempts.length).padStart(2,"0")}.${result.mime === "image/png" ? "png" : "webp"}`;
  const generatedHash = await sha256(result.bytes);
  try {
    // Record the response fingerprint before writing the file. A later process may
    // recover an interrupted attachment write only when both path and bytes match.
    await storage.saveJob({ ...intent, generatedPath, outputPath: generatedPath, generatedHash });
    await storage.saveAttachment(generatedPath, result.bytes, result.mime);
    const done = { ...intent, status: "complete" as const, generatedPath, outputPath: generatedPath, generatedHash, updatedAt: clock(), attempts: attempts.map((a,i)=>i===attempts.length-1?{...a,status:"complete" as const}:a) };
    await storage.saveJob(done); return done;
  } catch (error) {
    const failed = { ...intent, status: "failed" as const, generatedPath, outputPath: generatedPath, generatedHash,
      issue: issueText(error), updatedAt: clock(), attempts: attempts.map((a,i)=>i===attempts.length-1?{...a,status:"failed" as const}:a) };
    await storage.saveJob(failed); return failed;
  }
}
function issueText(error: unknown) { return (error instanceof Error ? error.message : String(error)).slice(0, 4000); }

export function isDiagramJob(value: unknown): value is DiagramJob {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  const safePath = (path: unknown, imageOnly: boolean) => typeof path === "string" && ordinaryVaultPath(path) && !path.includes(":") &&
    (!imageOnly || /\.(png|webp)$/i.test(path));
  const validOptions = (item: unknown, depth = 0): boolean => {
    if (depth > 5) return false;
    if (item === null || typeof item === "boolean") return true;
    if (typeof item === "string") return item.length <= 256;
    if (typeof item === "number") return Number.isFinite(item);
    if (Array.isArray(item)) return item.length <= 32 && item.every(value => validOptions(value, depth + 1));
    if (typeof item === "object") {
      const object = item as Record<string, unknown>;
      const keys = Object.keys(object);
      return keys.length <= 32 && keys.every(key => key.length <= 64 && key !== "__proto__" && key !== "constructor" && validOptions(object[key], depth + 1));
    }
    return false;
  };
  const validDate = (date: unknown) => typeof date === "string" && date.length <= 40 && Number.isFinite(Date.parse(date));
  const attemptsOk = v.attempts === undefined || (Array.isArray(v.attempts) && v.attempts.length <= 50 && v.attempts.every(entry => {
    if (!entry || typeof entry !== "object") return false;
    const attempt = entry as Record<string, unknown>;
    return validDate(attempt.startedAt) && ["calling", "complete", "uncertain", "failed"].includes(String(attempt.status));
  }));
  return typeof v.id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(v.id) && safePath(v.cropPath, true) && safePath(v.originalPath, false) &&
    (v.generatedPath === undefined || safePath(v.generatedPath, true)) && (v.outputPath === undefined || safePath(v.outputPath, true)) &&
    (v.generatedHash === undefined || typeof v.generatedHash === "string" && SHA256.test(v.generatedHash)) &&
    (v.issue === undefined || typeof v.issue === "string" && v.issue.length <= 4000) &&
    validDate(v.createdAt) && typeof v.updatedAt === "number" && Number.isFinite(v.updatedAt) && v.updatedAt >= 0 &&
    typeof v.cacheKey === "string" && SHA256.test(v.cacheKey) && typeof v.promptHash === "string" && SHA256.test(v.promptHash) &&
    typeof v.model === "string" && v.model.length > 0 && v.model.length <= 120 &&
    (v.options === undefined || validOptions(v.options)) && attemptsOk &&
    ["pending", "calling", "manual_retry", "complete", "failed"].includes(String(v.status));
}
