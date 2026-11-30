import { SHARED_ROOT, sharedHash, type SharedIO } from "./shared";
import { isDiagramJob, type DiagramJob } from "./diagrams";
import type { PromptFileSnapshot } from "./types";
import { validPromptFileSnapshot } from "./prompt-diagram-contracts.mjs";

const HEADER = "<!-- nomad-transcripts-diagram-job-v1 -->\n```json\n";
const FOOTER = "\n```\n";
const HASH = /^[a-f0-9]{64}$/;
const MAX_RECORDS = 250;
const MAX_BYTES = 64 * 1024;

export interface DiagramJobWithPrompt extends DiagramJob { prompt: PromptFileSnapshot; }
interface JournalRecord {
  version: 1; cacheKey: string; job: DiagramJobWithPrompt;
  ancestors: string[]; createdAt: number; recordId: string;
}
export class DiagramJobConflictError extends Error {
  constructor(message: string) { super(message); this.name = "DiagramJobConflictError"; }
}
function relativeRoot(root: string) {
  if (!root || root.startsWith("/") || /^[a-z]:/i.test(root) || /[\\\u0000-\u001f]/.test(root) ||
      root.split("/").some(part => !part || part === "." || part === ".."))
    throw new Error("Invalid shared diagram journal folder.");
  return root;
}
function cloneJob(input: DiagramJobWithPrompt): DiagramJobWithPrompt {
  // Strict field projection prevents local credentials or unrelated state from entering shared files.
  const job: DiagramJobWithPrompt = {
    id: input.id, status: input.status, cropPath: input.cropPath, originalPath: input.originalPath,
    cacheKey: input.cacheKey, promptHash: input.promptHash, model: input.model,
    updatedAt: input.updatedAt, createdAt: input.createdAt,
    prompt: { path: input.prompt.path, ...(input.prompt.id ? { id: input.prompt.id } : {}), text: input.prompt.text, hash: input.prompt.hash },
    ...(input.options ? { options: input.options } : {}),
    ...(input.generatedPath ? { generatedPath: input.generatedPath } : {}),
    ...(input.outputPath ? { outputPath: input.outputPath } : {}),
    ...(input.generatedHash ? { generatedHash: input.generatedHash } : {}),
    ...(input.attempts ? { attempts: input.attempts.map(attempt => ({ startedAt: attempt.startedAt, status: attempt.status })) } : {}),
  };
  return JSON.parse(JSON.stringify(job));
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value as object).sort().map(k => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
function cleanOptions(value: unknown, depth = 0): boolean {
  if (depth > 5) return false;
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.length <= 500 && !/[\u0000-\u001f]/.test(value);
  if (Array.isArray(value)) return value.length <= 32 && value.every(item => cleanOptions(item, depth + 1));
  if (!value || typeof value !== "object") return false;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length <= 32 && entries.every(([key, item]) => !/key|token|secret|credential|authorization/i.test(key) && key !== "__proto__" && cleanOptions(item, depth + 1));
}
async function validJob(job: DiagramJobWithPrompt, cacheKey: string) {
  if (!isDiagramJob(job) || job.cacheKey !== cacheKey || !validPromptFileSnapshot(job.prompt) ||
      job.promptHash !== job.prompt.hash.toLowerCase() || await sharedHash(job.prompt.text) !== job.prompt.hash.toLowerCase() ||
      (job.options !== undefined && !cleanOptions(job.options))) return false;
  if (job.options?.endpoint !== undefined) {
    if (typeof job.options.endpoint !== "string") return false;
    try {
      const endpoint = new URL(job.options.endpoint);
      if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return false;
    } catch { return false; }
  }
  return true;
}
function exactKeys(value: unknown, allowed: string[]) {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(key => allowed.includes(key));
}
function payload(record: Omit<JournalRecord, "recordId">) {
  return { version: record.version, cacheKey: record.cacheKey, job: record.job,
    ancestors: record.ancestors, createdAt: record.createdAt };
}
const encode = (record: JournalRecord) => HEADER + JSON.stringify({ ...payload(record), recordId: record.recordId }) + FOOTER;

/** Immutable shared journal; Sync siblings are surfaced as conflicts, never ordered by wall clock. */
export class SharedDiagramJobs {
  readonly folder: string;
  private now: () => number;
  private observed = new Map<string, string | null>();
  constructor(private io: SharedIO, root = SHARED_ROOT, now: () => number = Date.now) {
    this.folder = `${relativeRoot(root)}/DiagramJobs`;
    this.now = now;
  }
  private keyFolder(cacheKey: string) {
    if (!HASH.test(cacheKey)) throw new Error("Invalid diagram job cache identity.");
    return `${this.folder}/${cacheKey}`;
  }
  private async readRecords(cacheKey: string): Promise<JournalRecord[]> {
    const folder = this.keyFolder(cacheKey);
    if (!await this.io.exists(folder)) return [];
    const { files, folders } = await this.io.list(folder);
    if (folders.length || files.length > MAX_RECORDS) throw new DiagramJobConflictError("Shared diagram job history is too large or malformed. Manual review is required.");
    const records: JournalRecord[] = [];
    for (const path of files) {
      if (!path.startsWith(`${folder}/`) || path.slice(folder.length + 1).includes("/"))
        throw new DiagramJobConflictError("Shared diagram job history contains an invalid record path.");
      const match = /\/([a-f0-9]{64})\.md$/i.exec(path);
      if (!match) throw new DiagramJobConflictError("Shared diagram job history contains an invalid record path.");
      try {
        const body = await this.io.read(path);
        if (new TextEncoder().encode(body).length > MAX_BYTES || !body.startsWith(HEADER) || !body.endsWith(FOOTER)) throw new Error("Invalid envelope.");
        const raw = JSON.parse(body.slice(HEADER.length, -FOOTER.length)) as JournalRecord;
        if (!exactKeys(raw, ["version", "cacheKey", "job", "ancestors", "createdAt", "recordId"]) ||
            !raw || raw.version !== 1 || raw.cacheKey !== cacheKey || !await validJob(raw.job, cacheKey) ||
            !exactKeys(raw.job, ["id", "status", "cropPath", "originalPath", "cacheKey", "promptHash", "model", "options", "generatedPath", "outputPath", "generatedHash", "issue", "updatedAt", "createdAt", "attempts", "prompt"]) ||
            !exactKeys(raw.job.prompt, ["path", "id", "text", "hash"]) ||
            !Number.isSafeInteger(raw.createdAt) || raw.createdAt < 0 || !Array.isArray(raw.ancestors) || raw.ancestors.length > MAX_RECORDS ||
            raw.ancestors.some(item => typeof item !== "string" || !HASH.test(item) || item === raw.recordId) ||
            new Set(raw.ancestors).size !== raw.ancestors.length || raw.recordId !== match[1] || raw.recordId !== await sharedHash(stable(payload(raw))))
          throw new Error("Invalid diagram job record.");
        records.push(raw);
      } catch {
        throw new DiagramJobConflictError("Shared diagram job history is damaged. Manual review is required before retrying.");
      }
    }
    return records;
  }
  private heads(records: JournalRecord[]) {
    const ancestors = new Set(records.flatMap(record => record.ancestors));
    return records.filter(record => !ancestors.has(record.recordId));
  }
  private async ensureFolder(path: string) {
    let current = "";
    for (const part of path.split("/")) {
      current = current ? `${current}/${part}` : part;
      if (await this.io.exists(current)) continue;
      try { await this.io.mkdir(current); }
      catch (error) { if (!await this.io.exists(current)) throw error; }
      if (!await this.io.exists(current)) throw new Error(`Could not verify shared diagram journal folder ${current}.`);
    }
  }
  async load(cacheKey: string): Promise<DiagramJobWithPrompt | undefined> {
    const records = await this.readRecords(cacheKey);
    const heads = this.heads(records);
    if (heads.length > 1) throw new DiagramJobConflictError("This diagram has concurrent shared job histories. Review them before retrying to avoid a duplicate image request.");
    const head = heads[0];
    this.observed.set(cacheKey, head?.recordId ?? null);
    return head ? cloneJob(head.job) : undefined;
  }
  async save(input: DiagramJobWithPrompt): Promise<void> {
    const cacheKey = input?.cacheKey;
    const folder = this.keyFolder(cacheKey);
    const job = cloneJob(input);
    if (!await validJob(job, cacheKey)) throw new Error("Invalid shared diagram job or prompt snapshot.");
    const records = await this.readRecords(cacheKey);
    if (records.length >= MAX_RECORDS) throw new DiagramJobConflictError("Shared diagram job history reached its record limit. Manual review is required.");
    const heads = this.heads(records);
    if (heads.length > 1) throw new DiagramJobConflictError("This diagram has concurrent shared job histories. Review them before saving or retrying.");
    const head = heads[0];
    const expected = this.observed.get(cacheKey);
    if (this.observed.has(cacheKey) && expected !== (head?.recordId ?? null)) {
      if (head && stable(cloneJob(head.job)) === stable(job)) { this.observed.set(cacheKey, head.recordId); return; }
      throw new DiagramJobConflictError("The shared diagram job changed since it was loaded. Refresh its status before retrying.");
    }
    if (!this.observed.has(cacheKey) && head && stable(cloneJob(head.job)) !== stable(job))
      throw new DiagramJobConflictError("Load the latest shared diagram job before saving or retrying it.");
    if (head && stable(cloneJob(head.job)) === stable(job)) { this.observed.set(cacheKey, head.recordId); return; }
    const ancestors = head ? [...new Set([...head.ancestors, head.recordId])] : [];
    if (ancestors.length > MAX_RECORDS) throw new DiagramJobConflictError("Shared diagram job lineage is too long. Manual review is required.");
    const createdAt = this.now();
    if (!Number.isSafeInteger(createdAt) || createdAt < 0) throw new Error("Invalid shared diagram journal timestamp.");
    const base = { version: 1 as const, cacheKey, job, ancestors, createdAt };
    const recordId = await sharedHash(stable(base));
    const record: JournalRecord = { ...base, recordId };
    const path = `${folder}/${recordId}.md`, body = encode(record);
    if (new TextEncoder().encode(body).length > MAX_BYTES) throw new Error("Shared diagram job record exceeds the safe size limit.");
    await this.ensureFolder(folder);
    try { await this.io.create(path, body); }
    catch (error) {
      if (!await this.io.exists(path) || await this.io.read(path) !== body) throw error;
    }
    if (await this.io.read(path) !== body) throw new DiagramJobConflictError("Shared diagram journal write could not be verified; do not retry automatically.");
    this.observed.set(cacheKey, recordId);
  }
}
