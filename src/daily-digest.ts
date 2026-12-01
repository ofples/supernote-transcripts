/** Host-independent scheduler and publisher for local, changed-transcript digests. */
export const DAILY_DIGEST_STATE_VERSION = 1 as const;
export const DAILY_DIGEST_MAX_SOURCES = 100;
export const DAILY_DIGEST_MAX_EXCERPT = 320;
export const DAILY_DIGEST_MAX_CONTENT = 48_000;
export const DAILY_DIGEST_SNAPSHOT_DAYS = 30;

export interface DailyDigestSettings { enabled: boolean; folder: string; hour: number }
export interface DailyDigestSnapshot { outputPath: string; changedAt: string; contentHash: string; excerpt: string }
export type DailyDigestPublication = Omit<DailyDigestSnapshot, "outputPath">;
export interface DailyDigestIssue { kind: "write" | "conflict"; date: string; path: string; message: string }
export interface DailyDigestPending { date: string; path: string; marker: string; content: string; sourceCount: number }
export interface DailyDigestState {
  version: typeof DAILY_DIGEST_STATE_VERSION;
  /** Timestamp of the latest opt-in. Used to exclude earlier same-day changes. */
  enabledAt: string;
  /** Previous enabled state, omitted by older versions. */
  enabled?: boolean;
  /** The last calendar date completed or intentionally skipped. */
  processedThrough: string;
  pending?: DailyDigestPending;
  issue?: DailyDigestIssue;
}
export interface DailyDigestCalendar { localDay(isoNow: string): string; localHour(isoNow: string): number }
export interface DailyDigestStateStore { load(): Promise<unknown>; save(state: DailyDigestState): Promise<void> }
export interface DailyDigestNotes {
  read(path: string): Promise<string | null>;
  /** Must create exclusively and fail if the path already exists. */
  create(path: string, content: string): Promise<void>;
}
export interface DailyDigestRunOptions {
  settings: DailyDigestSettings;
  now: string;
  calendar: DailyDigestCalendar;
  stateStore: DailyDigestStateStore;
  listSnapshots(day: string, limit: number): Promise<DailyDigestSnapshot[]>;
  notes: DailyDigestNotes;
  maxCatchUpDays?: number;
  /** Migration recovery must not start a second legacy schedule. */
  pendingOnly?: boolean;
}
export interface DailyDigestOutcome { date: string; status: "created" | "reconciled" | "empty" | "pending" | "conflict" | "failed"; path?: string; message?: string }
export interface DailyDigestRunResult { state: DailyDigestState; outcomes: DailyDigestOutcome[]; nextAction?: string }

const isRecord = (v: any): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const validDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && dayShift(v, 0) === v;
const dayShift = (day: string, amount: number): string => {
  const d = new Date(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(d.getTime())) throw new Error("Invalid digest calendar date.");
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
};
function validateSettings(settings: DailyDigestSettings): void {
  if (!settings || typeof settings.enabled !== "boolean" || !Number.isInteger(settings.hour) || settings.hour < 0 || settings.hour > 23)
    throw new Error("Daily Digest settings are invalid.");
  validateFolder(settings.folder);
}
function validateFolder(folder: unknown): asserts folder is string {
  if (typeof folder !== "string" || !folder.trim() || folder.length > 512 || /[\u0000-\u001f\u007f]/u.test(folder) ||
      folder.startsWith("/") || folder.includes("\\") || /^[a-z]:/iu.test(folder) ||
      folder.split("/").some(p => !p || p === "." || p === ".." || p.startsWith(".")))
    throw new Error("Choose a valid vault folder for Daily Digests.");
}
function validateState(value: unknown): DailyDigestState {
  const s: any = value;
  if (!isRecord(s) || s.version !== DAILY_DIGEST_STATE_VERSION || !validDay(s.processedThrough) || typeof s.enabledAt !== "string" || !Number.isFinite(Date.parse(s.enabledAt)) ||
      (s.enabled !== undefined && typeof s.enabled !== "boolean"))
    throw new Error("Saved Daily Digest state is invalid.");
  if (s.pending !== undefined) {
    const p = s.pending;
    if (!isRecord(p) || !validDay(p.date) || p.date <= s.processedThrough || typeof p.path !== "string" || !p.path || typeof p.marker !== "string" ||
        !p.marker || typeof p.content !== "string" || p.content.length > DAILY_DIGEST_MAX_CONTENT ||
        !Number.isInteger(p.sourceCount) || p.sourceCount < 0 || p.sourceCount > DAILY_DIGEST_MAX_SOURCES ||
        !/^supernote-daily-digest:v1:\d{4}-\d\d-\d\d:[a-f0-9]{8}$/u.test(p.marker) ||
        !p.marker.startsWith(`supernote-daily-digest:v1:${p.date}:`) ||
        p.path !== `${p.path.split("/").slice(0, -1).join("/")}/${p.date}.md` ||
        !p.content.startsWith(`<!-- ${p.marker} -->\n`)) throw new Error("Saved Daily Digest retry intent is invalid.");
    validateFolder(p.path.slice(0, p.path.lastIndexOf("/")));
  }
  if (s.issue !== undefined && (!isRecord(s.issue) || !["write", "conflict"].includes(s.issue.kind) || !validDay(s.issue.date) ||
      typeof s.issue.path !== "string" || typeof s.issue.message !== "string" || s.issue.message.length > 1000))
    throw new Error("Saved Daily Digest issue is invalid.");
  return s as DailyDigestState;
}
const cleanExcerpt = (value: string): string => value
  .replace(/<!--[^]*?-->/gu, " ").replace(/<[^>]*>/gu, " ").replace(/^\s{0,3}#{1,6}\s*/gmu, "")
  .replace(/[\r\n\t]+/gu, " ").replace(/\s{2,}/gu, " ").trim().slice(0, DAILY_DIGEST_MAX_EXCERPT);
const safeLink = (path: string, folder: string): string => {
  if (!path || path.length > 1024 || /[\u0000-\u001f\u007f]/u.test(path) || /^[\\/]/u.test(path) || /^[a-z]:/iu.test(path) ||
      !/\.md$/iu.test(path) || path.includes("\\") || path.split("/").some(p => !p || p === "." || p === ".." || p.startsWith(".")))
    throw new Error("A published transcript has an invalid vault path.");
  const from = folder.split("/"), to = path.split("/");
  const name = to[to.length - 1].replace(/\.md$/iu, "");
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++;
  const uri = "../".repeat(from.length - common) + to.slice(common).map(part =>
    encodeURIComponent(part).replace(/[!'()*]/g, char => "%" + char.charCodeAt(0).toString(16))).join("/");
  return `[${name.replace(/[\\`*_{}\[\]()#+.!|>]/gu, "\\$&")}](${uri})`;
};
function buildPending(folder: string, day: string, snapshots: DailyDigestSnapshot[], localDay: (iso: string) => string): DailyDigestPending {
  if (!Array.isArray(snapshots) || snapshots.length > DAILY_DIGEST_MAX_SOURCES) throw new Error("Daily Digest source list exceeded its limit.");
  const sorted = [...snapshots].sort((a, b) => a.outputPath.localeCompare(b.outputPath));
  const seen = new Set<string>();
  const entries = sorted.map(s => {
    if (!isRecord(s) || typeof s.outputPath !== "string" || !Number.isFinite(Date.parse(s.changedAt)) || localDay(s.changedAt) !== day ||
        typeof s.contentHash !== "string" || !/^[a-f0-9]{16,128}$/iu.test(s.contentHash) || typeof s.excerpt !== "string")
      throw new Error("A Daily Digest source snapshot is invalid.");
    if (seen.has(s.outputPath)) throw new Error("A transcript appeared more than once in the Daily Digest source list.");
    seen.add(s.outputPath);
    const excerpt = cleanExcerpt(s.excerpt);
    const escapedExcerpt = excerpt.replace(/[\\`*_{}\[\]()#+.!|>]/gu, "\\$&");
    return `- ${safeLink(s.outputPath,folder)}${escapedExcerpt ? `\n  > ${escapedExcerpt}` : ""}`;
  });
  const base = `# Daily Digest — ${day}\n\n${entries.join("\n\n")}\n`;
  if (base.length + 160 > DAILY_DIGEST_MAX_CONTENT) throw new Error("Daily Digest content exceeded its size limit.");
  // Stable marker lets a restart distinguish the exact note written by this intent.
  const fingerprint = sorted.map(s => `${s.outputPath}\0${s.changedAt}\0${s.contentHash}`).join("\n");
  let hash = 2166136261;
  for (let i = 0; i < fingerprint.length; i++) hash = Math.imul(hash ^ fingerprint.charCodeAt(i), 16777619) >>> 0;
  const marker = `supernote-daily-digest:v1:${day}:${hash.toString(16).padStart(8, "0")}`;
  const content = `<!-- ${marker} -->\n${base}`;
  return { date: day, path: `${folder.replace(/[\\/]+$/u, "")}/${day}.md`, marker, content, sourceCount: entries.length };
}

export async function enableDailyDigest(args: Pick<DailyDigestRunOptions, "now" | "calendar" | "stateStore">): Promise<DailyDigestState> {
  const day = args.calendar.localDay(args.now);
  if (!validDay(day)) throw new Error("Digest calendar returned an invalid local date.");
  let state: DailyDigestState;
  const previous = await args.stateStore.load();
  if (previous === undefined || previous === null) state = { version: DAILY_DIGEST_STATE_VERSION, enabledAt: args.now, processedThrough: dayShift(day, -1) };
  else {
    state = validateState(previous);
    state.enabledAt = args.now;
    if (!state.pending && !state.issue && state.processedThrough < dayShift(day, -1)) state.processedThrough = dayShift(day, -1);
  }
  state.enabled = true;
  await args.stateStore.save(state);
  return state;
}

async function publishPending(args: DailyDigestRunOptions, state: DailyDigestState, outcomes: DailyDigestOutcome[], explicitRetry: boolean): Promise<void> {
  const pending = state.pending;
  if (!pending) return;
  try {
    const existing = await args.notes.read(pending.path);
    if (existing === null && state.issue && !explicitRetry) {
      outcomes.push({ date: pending.date, status: state.issue.kind === "conflict" ? "conflict" : "pending", path: pending.path, message: state.issue.message });
      return;
    }
    if (existing !== null) {
      if (existing !== pending.content) {
        state.issue = { kind: "conflict", date: pending.date, path: pending.path, message: "A different note already uses this Daily Digest path. Move or rename it, then retry." };
        await args.stateStore.save(state);
        outcomes.push({ date: pending.date, status: "conflict", path: pending.path, message: state.issue.message });
        return;
      }
      const completed: DailyDigestState = { ...state, processedThrough: pending.date };
      delete completed.pending; delete completed.issue;
      await args.stateStore.save(completed);
      Object.assign(state, completed);
      delete state.pending; delete state.issue;
      outcomes.push({ date: pending.date, status: "reconciled", path: pending.path });
      return;
    }
    try { await args.notes.create(pending.path, pending.content); }
    catch (error) {
      // An exclusive-create race or ambiguous acknowledgment is reconciled by exact readback.
      const after = await args.notes.read(pending.path);
      if (after !== pending.content) {
        if (after !== null) {
          state.issue = { kind: "conflict", date: pending.date, path: pending.path, message: "A different note appeared at this Daily Digest path while it was being created. Move or rename it, then retry." };
          await args.stateStore.save(state);
          outcomes.push({ date: pending.date, status: "conflict", path: pending.path, message: state.issue.message });
          return;
        }
        throw error;
      }
    }
    const verify = await args.notes.read(pending.path);
    if (verify !== pending.content) throw new Error("The new Daily Digest could not be verified after writing.");
    const completed: DailyDigestState = { ...state, processedThrough: pending.date };
    delete completed.pending; delete completed.issue;
    await args.stateStore.save(completed);
    Object.assign(state, completed);
    delete state.pending; delete state.issue;
    outcomes.push({ date: pending.date, status: "created", path: pending.path });
  } catch (error) {
    state.issue = { kind: "write", date: pending.date, path: pending.path, message: error instanceof Error ? error.message.slice(0, 1000) : "Daily Digest write failed." };
    await args.stateStore.save(state);
    outcomes.push({ date: pending.date, status: "failed", path: pending.path, message: state.issue.message });
  }
}

async function run(args: DailyDigestRunOptions, explicitRetry: boolean): Promise<DailyDigestRunResult> {
  validateSettings(args.settings);
  if (!Number.isFinite(Date.parse(args.now))) throw new Error("Invalid Daily Digest clock value.");
  const saved = validateState(await args.stateStore.load());
  const state = args.settings.enabled && saved.enabled === false ? await enableDailyDigest(args) : saved;
  const outcomes: DailyDigestOutcome[] = [];
  const recoveryDay=args.pendingOnly?(state.pending?.date??state.issue?.date):undefined;
  if(args.pendingOnly&&!recoveryDay)return {state,outcomes};
  if (!args.settings.enabled) {
    const today = args.calendar.localDay(args.now);
    if (!validDay(today)) throw new Error("Digest calendar returned an invalid local date.");
    const closed = dayShift(today, -1);
    const advance = !state.pending && !state.issue && closed > state.processedThrough;
    if (state.enabled !== false || advance) {
      state.enabled = false;
      if (advance) state.processedThrough = closed;
      await args.stateStore.save(state);
    }
    return { state, outcomes, nextAction: state.issue ? "Resolve the issue and use Retry Daily Digest." : undefined };
  }
  if (explicitRetry && state.issue && !state.pending) delete state.issue;
  if (state.pending) {
    await publishPending(args, state, outcomes, explicitRetry);
    if(args.pendingOnly)return {state,outcomes,nextAction:state.issue?"Resolve the previous digest issue and retry.":undefined};
  }
  if (state.pending || state.issue) return { state, outcomes, nextAction: state.issue ? "Resolve the issue and use Retry Daily Digest." : "Retry the pending Daily Digest." };
  if (!args.settings.enabled) return { state, outcomes };
  const today = args.calendar.localDay(args.now), hour = args.calendar.localHour(args.now);
  if (!validDay(today) || !Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error("Digest calendar returned invalid local time.");
  if (hour < args.settings.hour && !explicitRetry) return { state, outcomes };
  const dueThrough = recoveryDay??dayShift(today, -1);
  const maxDays = args.pendingOnly?1:Math.max(1, Math.min(7, Math.floor(args.maxCatchUpDays ?? 3)));
  for (let i = 0; i < maxDays; i++) {
    const day = recoveryDay??dayShift(state.processedThrough, 1);
    if (day > dueThrough) break;
    let snapshots: DailyDigestSnapshot[];
    try { snapshots = await args.listSnapshots(day, DAILY_DIGEST_MAX_SOURCES); }
    catch (error) {
      const path = `${args.settings.folder.replace(/[\\/]+$/u, "")}/${day}.md`;
      state.issue = { kind: "write", date: day, path, message: error instanceof Error ? error.message.slice(0, 1000) : "Could not read published transcript snapshots." };
      await args.stateStore.save(state);
      outcomes.push({ date: day, status: "failed", message: state.issue.message });
      break;
    }
    snapshots = snapshots.filter(s => Date.parse(s.changedAt) >= Date.parse(state.enabledAt));
    let pending: DailyDigestPending;
    try { pending = buildPending(args.settings.folder, day, snapshots, args.calendar.localDay); }
    catch (error) {
      const path = `${args.settings.folder.replace(/[\\/]+$/u, "")}/${day}.md`;
      state.issue = { kind: "write", date: day, path, message: error instanceof Error ? error.message.slice(0, 1000) : "Could not prepare the Daily Digest." };
      await args.stateStore.save(state);
      outcomes.push({ date: day, status: "failed", message: state.issue.message });
      break;
    }
    if (!pending.sourceCount) {
      state.processedThrough = day;
      await args.stateStore.save(state);
      outcomes.push({ date: day, status: "empty", message: "No published transcripts changed on this date." });
      continue;
    }
    state.pending = pending;
    await args.stateStore.save(state); // durable intent before touching the vault
    await publishPending(args, state, outcomes, false);
    if (state.pending || state.issue) break;
  }
  return { state, outcomes, nextAction: state.issue ? "Resolve the issue and use Retry Daily Digest." : undefined };
}

export function runDailyDigest(args: DailyDigestRunOptions): Promise<DailyDigestRunResult> { return run(args, false); }
/** Check closed days now, including a failed or conflicting intent. */
export function retryDailyDigest(args: DailyDigestRunOptions): Promise<DailyDigestRunResult> { return run(args, true); }
