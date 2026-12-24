/** Device-local durable jobs for manual and scheduled transcript digests. */
import { sharedHash } from "./shared";
import { ordinaryVaultPath, validPromptFileRef } from "./prompt-diagram-contracts.mjs";

export interface DigestWorkflowSettings {
  mode: "ai" | "excerpts";
  ruleIds: string[];
  period: "today" | "yesterday" | "since-last" | "custom";
  from?: string;
  to?: string;
  promptFile?: { path: string; id?: string };
  profileId?: string;
  folder: string;
  refresh: "none" | "local" | "cloud" | "wifi";
  schedule: { enabled: boolean; hour: number; minute: number; weekdays: number[]; missed: "run" | "skip" };
}
export interface DigestWorkflowRange { from: string; to: string; after?: string; through?: string }
export interface DigestWorkflowSource { path: string; ruleId: string; day: string; text: string; hash?: string; changedAt?: string }
export interface DigestWorkflowScope { settings: DigestWorkflowSettings; range: DigestWorkflowRange }
export interface DigestWorkflowRecipe {
  prompt: string;
  recipe: string;
  /** Non-secret, serializable provider options only. */
  options?: Record<string, string | number | boolean | null>;
}
export interface DigestWorkflowInput extends DigestWorkflowScope, DigestWorkflowRecipe {
  sources: (DigestWorkflowSource & { hash: string })[];
  warnings: string[];
  hash: string;
}
export type DigestWorkflowStage =
  "refresh" | "collect" | "ready" | "requesting" | "generated" | "publish" | "complete" | "empty" | "failed" | "uncertain";
export interface DigestWorkflowIssue { stage: DigestWorkflowStage; message: string; at: string }
export interface DigestWorkflowRun extends DigestWorkflowScope {
  id: string;
  stage: DigestWorkflowStage;
  createdAt: string;
  updatedAt: string;
  path?: string;
  input?: DigestWorkflowInput;
  generated?: string;
  generatedHash?: string;
  dispatchId?: string;
  issues: DigestWorkflowIssue[];
  scheduleDay?: string;
}
export interface DigestWorkflowState {
  version: 1;
  scheduleEnabledAt?: string;
  scheduleSignature?: string;
  runs: DigestWorkflowRun[];
}
export interface DigestWorkflowPorts {
  load(): Promise<unknown>;
  /** Atomically replace the device-local state. A failed save must preserve the previous state. */
  save(state: DigestWorkflowState): Promise<void>;
  read(path: string): Promise<string | null>;
  /** Exclusive create. The caller verifies the contents independently. */
  create(path: string, text: string): Promise<void>;
  refresh?(scope: DigestWorkflowScope): Promise<string[] | void>;
  collect(scope: DigestWorkflowScope): Promise<{ sources: DigestWorkflowSource[]; warnings?: string[] }>;
  prepare?(scope: DigestWorkflowScope): Promise<DigestWorkflowRecipe>;
  /** Await markDispatched immediately before starting the actual provider request. */
  generate?(input: DigestWorkflowInput, markDispatched: () => Promise<void>): Promise<string>;
  now?(): Date;
}

const MAX_SOURCES = 100;
const MAX_INPUT = 400_000;
const MAX_RESPONSE = 400_000;
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-f0-9]{24}$/;
const STAGES = ["refresh", "collect", "ready", "requesting", "generated", "publish", "complete", "empty", "failed", "uncertain"];
const isRecord = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value);
const validTime = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const isDay = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const time = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === value;
};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const newId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, "0")).join("");
const localDay = (date: Date): string => `${date.getFullYear().toString().padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
function shiftDay(day: string, by: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + by);
  return date.toISOString().slice(0, 10);
}
function localSlot(day: string, hour: number, minute: number): Date {
  const date = new Date(`${day}T00:00:00`);
  date.setHours(hour, minute, 0, 0);
  return date;
}
export function defaultDigestWorkflowSettings(): DigestWorkflowSettings {
  return { mode: "ai", ruleIds: [], period: "today", folder: "Daily Digests", refresh: "none",
    schedule: { enabled: false, hour: 19, minute: 0, weekdays: [0, 1, 2, 3, 4, 5, 6], missed: "skip" } };
}
export function validateDigestWorkflowSettings(value: unknown): asserts value is DigestWorkflowSettings {
  if (!isRecord(value) || !["ai", "excerpts"].includes(value.mode) || !Array.isArray(value.ruleIds) ||
      value.ruleIds.length > MAX_SOURCES || value.ruleIds.some((id: unknown) => typeof id !== "string" || !id.trim() || id.length > 250) ||
      new Set(value.ruleIds).size !== value.ruleIds.length || !["today", "yesterday", "since-last", "custom"].includes(value.period) ||
      !ordinaryVaultPath(value.folder) || !["none", "local", "cloud", "wifi"].includes(value.refresh) ||
      (value.from !== undefined && !isDay(value.from)) || (value.to !== undefined && !isDay(value.to)) ||
      (value.period === "custom" && (!isDay(value.from) || !isDay(value.to) || value.from > value.to)) ||
      (value.promptFile !== undefined && !validPromptFileRef(value.promptFile)) ||
      (value.profileId !== undefined && (typeof value.profileId !== "string" || !value.profileId.trim() || value.profileId.length > 250)))
    throw Error("Digest workflow settings are invalid.");
  const schedule = value.schedule;
  if (!isRecord(schedule) || typeof schedule.enabled !== "boolean" || !integer(schedule.hour, 0, 23) ||
      !integer(schedule.minute, 0, 59) || !Array.isArray(schedule.weekdays) ||
      !schedule.weekdays.length || schedule.weekdays.some((day: unknown) => !integer(day, 0, 6)) ||
      new Set(schedule.weekdays).size !== schedule.weekdays.length || !["run", "skip"].includes(schedule.missed))
    throw Error("Digest workflow schedule is invalid.");
}
export function normalizeDigestWorkflowSettings(value: unknown): DigestWorkflowSettings {
  if (value === undefined || value === null) return defaultDigestWorkflowSettings();
  validateDigestWorkflowSettings(value);
  const { mode, ruleIds, period, from, to, promptFile, profileId, folder, refresh, schedule } = value;
  return { mode, ruleIds: [...ruleIds].sort(), period, ...(from ? { from } : {}), ...(to ? { to } : {}),
    ...(promptFile ? { promptFile: { path: promptFile.path, ...(promptFile.id ? { id: promptFile.id } : {}) } } : {}),
    ...(profileId ? { profileId } : {}), folder, refresh,
    schedule: { enabled: schedule.enabled, hour: schedule.hour, minute: schedule.minute,
      weekdays: [...schedule.weekdays].sort((a, b) => a - b), missed: schedule.missed } };
}
export function digestWorkflowRange(settings: DigestWorkflowSettings, day: string, lastDay?: string): DigestWorkflowRange {
  validateDigestWorkflowSettings(settings);
  if (!isDay(day) || (lastDay !== undefined && !isDay(lastDay))) throw Error("Invalid digest calendar date.");
  if (settings.period === "custom") return { from: settings.from!, to: settings.to! };
  const end = settings.period === "yesterday" ? shiftDay(day, -1) : day;
  // Re-include the last successful day in case newer transcripts appeared on it.
  return { from: settings.period === "since-last" && lastDay && lastDay <= end ? lastDay : end, to: end };
}
export function digestWorkflowDue(
  schedule: DigestWorkflowSettings["schedule"], optInAt: string, now: Date, handledDays: readonly string[],
): string | undefined {
  if (!schedule.enabled) return;
  const cutoff = Date.parse(optInAt);
  if (!Number.isFinite(cutoff) || !Number.isFinite(now.getTime())) throw Error("Invalid digest schedule clock.");
  const today = localDay(now);
  // The newest elapsed eligible slot is at most seven days old.
  for (let offset = 0; offset <= 7; offset++) {
    const day = shiftDay(today, -offset);
    const slot = localSlot(day, schedule.hour, schedule.minute);
    if (!schedule.weekdays.includes(slot.getDay()) || slot.getTime() > now.getTime()) continue;
    if (slot.getTime() < cutoff || handledDays.includes(day)) return;
    if (schedule.missed === "skip" && now.getTime() - slot.getTime() >= 60_000) return;
    return day;
  }
}

function checkedRecipe(recipe: DigestWorkflowRecipe): DigestWorkflowRecipe {
  if (!isRecord(recipe) || typeof recipe.prompt !== "string" || recipe.prompt.length > MAX_INPUT ||
      typeof recipe.recipe !== "string" || !recipe.recipe.trim() || recipe.recipe.length > 1024 ||
      (recipe.options !== undefined && (!isRecord(recipe.options) || Object.keys(recipe.options).length > 50 ||
        Object.values(recipe.options).some((item: unknown) => item !== null &&
          !(typeof item === "boolean" || typeof item === "number" && Number.isFinite(item) || typeof item === "string" && item.length <= 4096)))))
    throw Error("Digest provider recipe is invalid.");
  return { prompt: recipe.prompt, recipe: recipe.recipe,
    ...(recipe.options ? { options: Object.fromEntries(Object.entries(recipe.options).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) } : {}) };
}
const validRange = (value: unknown): value is DigestWorkflowRange =>
  isRecord(value) && isDay(value.from) && isDay(value.to) && value.from <= value.to &&
  (value.after === undefined || validTime(value.after)) && (value.through === undefined || validTime(value.through));
const validSource = (value: unknown): value is DigestWorkflowSource =>
  isRecord(value) && ordinaryVaultPath(value.path) && /\.md$/i.test(value.path) &&
  typeof value.ruleId === "string" && isDay(value.day) && typeof value.text === "string" &&
  (value.changedAt === undefined || validTime(value.changedAt));
function sourceInRange(source: DigestWorkflowSource, range: DigestWorkflowRange): boolean {
  if (source.day < range.from || source.day > range.to) return false;
  const changed = source.changedAt ? Date.parse(source.changedAt) : undefined;
  if (range.after && (changed === undefined || changed <= Date.parse(range.after))) return false;
  return !range.through || changed === undefined || changed <= Date.parse(range.through);
}
const digestText = (text: string): string => text.replace(/[\\`*_{}\[\]()#+.!|>]/g, "\\$&");
const rangeLabel = ({ from, to }: DigestWorkflowRange): string => from === to ? from : `${from} to ${to}`;
function sourceLink(source: DigestWorkflowSource, folder: string): string {
  const from = folder.split("/"), to = source.path.split("/");
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same]) same++;
  const uri = "../".repeat(from.length - same) + to.slice(same).map(part =>
    encodeURIComponent(part).replace(/[!'()*]/g, ch => "%" + ch.charCodeAt(0).toString(16))).join("/");
  return `[${digestText(to[to.length - 1].replace(/\.md$/i, ""))}](${uri})`;
}
function body(run: DigestWorkflowRun): string {
  const input = run.input!;
  const warnings = input.warnings.length ? `\n\n## Coverage\n\n${input.warnings.map(w => `- ${digestText(w)}`).join("\n")}` : "";
  const links = input.sources.map(source =>
    `- ${sourceLink(source, run.settings.folder)} · ${source.day} · \`${source.hash.slice(0, 12)}\``).join("\n");
  return `<!-- supernote-digest-workflow:v1:${input.hash} -->\n# Transcript Digest — ${rangeLabel(run.range)}\n\n` +
    `${run.generated!.trim()}${warnings}\n\n## Sources\n\n${links}\n`;
}
function makeExcerpt(input: DigestWorkflowInput): string {
  return input.sources.map(source => `- ${sourceLink(source, input.settings.folder)}\n  > ${digestText(source.text
    .replace(/^---\r?\nnomad_transcripts: true\r?\n(?:supernote_transcripts_version: 1\r?\n)?---\r?\n(?:\r?\n# [^\r\n]*\r?\n)?/, "")
    .replace(/^Generated transcription\. Handwritten originals are unchanged\.\r?$/m, "")
    .replace(/<!--[^]*?-->/g, " ").replace(/\s+/g, " ").trim().slice(0, 320))}`).join("\n\n");
}
function inputFingerprint(input: Omit<DigestWorkflowInput, "hash">): Promise<string> {
  const { settings, range, sources, warnings, prompt, recipe, options } = input;
  return sharedHash(JSON.stringify([settings.mode, settings.ruleIds, range.from, range.to,
    sources.map(s => [s.path, s.ruleId, s.day, s.changedAt ?? null, s.hash]), warnings, prompt, recipe, options ?? null]));
}
const errorMessage = (value: unknown): string =>
  (value instanceof Error ? value.message : "The digest workflow failed.").replace(/\s+/g, " ").slice(0, 1000);

export class DigestWorkflowEngine {
  private queue: Promise<unknown> = Promise.resolve();
  private unsavedResponse?: { id: string; inputHash: string; path: string; dispatchId: string; text: string };
  constructor(private readonly ports: DigestWorkflowPorts) {}

  run(settings: DigestWorkflowSettings): Promise<DigestWorkflowRun> {
    const frozen = normalizeDigestWorkflowSettings(settings);
    return this.serial(async () => this.start(await this.load(), frozen));
  }
  configure(settings: DigestWorkflowSettings): Promise<void> {
    const frozen = normalizeDigestWorkflowSettings(settings);
    return this.serial(async () => {
      await this.configureSchedule(await this.load(), frozen.schedule, this.now());
    });
  }
  tick(settings: DigestWorkflowSettings): Promise<DigestWorkflowRun | undefined> {
    const frozen = normalizeDigestWorkflowSettings(settings);
    return this.serial(async () => {
      const state = await this.load(), now = this.now();
      await this.configureSchedule(state, frozen.schedule, now);
      if (!state.scheduleEnabledAt) return;
      const due = digestWorkflowDue(frozen.schedule, state.scheduleEnabledAt, now,
        state.runs.flatMap(run => run.scheduleDay ? [run.scheduleDay] : []));
      return due ? this.start(state, frozen, due) : undefined;
    });
  }
  private async configureSchedule(state: DigestWorkflowState, schedule: DigestWorkflowSettings["schedule"], now: Date): Promise<void> {
    if (!schedule.enabled) {
      if (state.scheduleEnabledAt || state.scheduleSignature) {
        delete state.scheduleEnabledAt;
        delete state.scheduleSignature;
        await this.persist(state);
      }
      return;
    }
    const signature = await sharedHash(JSON.stringify([schedule.hour, schedule.minute, schedule.weekdays]));
    if (state.scheduleEnabledAt && state.scheduleSignature === signature) return;
    if (!state.scheduleEnabledAt || state.scheduleSignature) state.scheduleEnabledAt = now.toISOString();
    state.scheduleSignature = signature;
    await this.persist(state);
  }
  history(): Promise<DigestWorkflowRun[]> {
    return this.serial(async () => clone((await this.load()).runs).reverse());
  }
  retry(id: string, options: { copy?: boolean; allowRequest?: boolean } = {}): Promise<DigestWorkflowRun> {
    return this.serial(async () => {
      const state = await this.load(), run = state.runs.find(item => item.id === id);
      if (!run) throw Error("Digest run was not found.");
      if (options.copy) {
        if (run.generated === undefined || !run.input) throw Error("There is no saved digest response to copy.");
        await this.transition(state, run, "generated", { path: await this.copyPath(run) });
      } else if (run.stage === "complete" || run.stage === "empty") return clone(run);
      else if (run.stage === "uncertain" && !options.allowRequest)
        throw Error("The previous digest request may have reached the provider. Explicit authorization is required to request again.");
      return this.advance(state, run);
    });
  }
  private now(): Date {
    const date = this.ports.now?.() ?? new Date();
    if (!Number.isFinite(date.getTime())) throw Error("Invalid digest workflow clock.");
    return date;
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.queue.then(operation);
    this.queue = task.catch(() => undefined);
    return task;
  }
  private async persist(state: DigestWorkflowState): Promise<void> { await this.ports.save(clone(state)); }
  private async load(): Promise<DigestWorkflowState> {
    const raw = await this.ports.load();
    const recovery = this.unsavedResponse;
    if (raw == null && !recovery) return { version: 1, runs: [] };
    if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.runs) ||
        (raw.scheduleEnabledAt !== undefined && !validTime(raw.scheduleEnabledAt)) ||
        (raw.scheduleSignature !== undefined && (typeof raw.scheduleSignature !== "string" || !HASH.test(raw.scheduleSignature))))
      throw Error("Saved digest workflow state is invalid.");
    const state = clone(raw) as DigestWorkflowState, ids = new Set<string>(), days = new Set<string>();
    let changed = false;
    let recovered = false;
    for (const run of state.runs) {
      if (!isRecord(run) || typeof run.id !== "string" || !ID.test(run.id) || ids.has(run.id) || !STAGES.includes(run.stage) ||
          !validTime(run.createdAt) || !validTime(run.updatedAt) || !validRange(run.range) ||
          !Array.isArray(run.issues) || run.issues.some(issue => !isRecord(issue) ||
            !STAGES.includes(issue.stage) || typeof issue.message !== "string" || issue.message.length > 1000 || !validTime(issue.at)) ||
          (run.dispatchId !== undefined && (typeof run.dispatchId !== "string" || !ID.test(run.dispatchId))) ||
          (run.scheduleDay !== undefined && (!isDay(run.scheduleDay) || days.has(run.scheduleDay))))
        throw Error("Saved digest workflow run is invalid.");
      validateDigestWorkflowSettings(run.settings);
      if (run.path !== undefined && (!ordinaryVaultPath(run.path) || !/\.md$/i.test(run.path) ||
          run.path.slice(0, run.path.lastIndexOf("/")) !== run.settings.folder))
        throw Error("Saved digest workflow output path is invalid.");
      if (run.generated !== undefined && (!run.input || typeof run.generated !== "string" || !run.generated.trim() ||
          run.generated.length > MAX_RESPONSE || !run.path || typeof run.generatedHash !== "string" || !HASH.test(run.generatedHash)))
        throw Error("Saved digest workflow response is invalid.");
      if (run.input !== undefined) await this.validateInput(run);
      if (["ready", "requesting", "generated", "publish", "complete", "empty", "uncertain"].includes(run.stage) && !run.input ||
          ["generated", "publish", "complete"].includes(run.stage) && run.generated === undefined)
        throw Error("Saved digest workflow stage has missing data.");
      ids.add(run.id);
      if (run.scheduleDay) days.add(run.scheduleDay);
      if (recovery?.id === run.id) {
        if (run.input?.hash !== recovery.inputHash || run.path !== recovery.path || run.dispatchId !== recovery.dispatchId)
          throw Error("The saved digest job no longer matches the response held in memory.");
        const generatedHash = await sharedHash(recovery.text);
        if (run.stage === "requesting" || run.stage === "uncertain") {
          run.generated = recovery.text;
          run.generatedHash = generatedHash;
          run.stage = "generated";
          this.issue(run, "generated", "Recovered the digest response held in memory after a save failure.");
          changed = true;
        } else if (run.generated !== recovery.text || run.generatedHash !== generatedHash)
          throw Error("The saved digest job no longer matches the response held in memory.");
        recovered = true;
      }
      if (run.stage === "requesting") {
        this.issue(run, "requesting", "The digest request was interrupted after dispatch. The provider outcome is unknown.");
        run.stage = "uncertain";
        changed = true;
      }
    }
    if (recovery && !recovered) throw Error("The saved digest job for the response held in memory could not be found.");
    if (changed) await this.persist(state);
    if (recovered) this.unsavedResponse = undefined;
    return state;
  }
  private async validateInput(run: DigestWorkflowRun): Promise<void> {
    const input = run.input!;
    if (!isRecord(input) || JSON.stringify(input.settings) !== JSON.stringify(run.settings) ||
        !validRange(input.range) || JSON.stringify(input.range) !== JSON.stringify(run.range) ||
        !Array.isArray(input.sources) || input.sources.length > MAX_SOURCES ||
        !Array.isArray(input.warnings) || input.warnings.length > MAX_SOURCES || input.warnings.some(w => typeof w !== "string" || w.length > 1000) ||
        typeof input.hash !== "string" || !HASH.test(input.hash))
      throw Error("Saved digest workflow input is invalid.");
    checkedRecipe(input);
    let length = input.prompt.length;
    const paths = new Set<string>();
    for (const source of input.sources) {
      if (!validSource(source) || paths.has(source.path) || !sourceInRange(source, run.range) ||
          (run.settings.ruleIds.length && !run.settings.ruleIds.includes(source.ruleId)) ||
          typeof source.hash !== "string" || !HASH.test(source.hash) ||
          (length += source.text.length) > MAX_INPUT || await sharedHash(source.text) !== source.hash)
        throw Error("Saved digest source snapshot is invalid.");
      paths.add(source.path);
    }
    if (await inputFingerprint(input) !== input.hash) throw Error("Saved digest workflow input fingerprint changed.");
  }
  private async start(state: DigestWorkflowState, settings: DigestWorkflowSettings, scheduleDay?: string): Promise<DigestWorkflowRun> {
    const createdAt = this.now().toISOString();
    const day = scheduleDay ?? localDay(new Date(createdAt));
    const previous = settings.period === "since-last" ? [...state.runs].reverse().find(run =>
      run.stage === "complete" && run.range.to <= day && JSON.stringify(run.settings.ruleIds) === JSON.stringify(settings.ruleIds)) : undefined;
    const range = digestWorkflowRange(settings, day, previous?.range.to);
    if (previous) range.after = previous.range.through ?? previous.createdAt;
    const id = newId();
    const run: DigestWorkflowRun = { id, settings, range, stage: "refresh", createdAt, updatedAt: createdAt, issues: [], ...(scheduleDay ? { scheduleDay } : {}) };
    state.runs.push(run);
    await this.persist(state);
    return this.advance(state, run);
  }
  private issue(run: DigestWorkflowRun, stage: DigestWorkflowStage, message: string): void {
    run.updatedAt = this.now().toISOString();
    run.issues.push({ stage, message, at: run.updatedAt });
  }
  private async transition(state: DigestWorkflowState, run: DigestWorkflowRun, stage: DigestWorkflowStage,
    patch: Partial<DigestWorkflowRun> = {}): Promise<void> {
    const next = { ...run, ...patch, stage, updatedAt: this.now().toISOString() };
    await this.persist({ ...state, runs: state.runs.map(current => current === run ? next : current) });
    Object.assign(run, next);
  }
  private async failure(state: DigestWorkflowState, run: DigestWorkflowRun, at: DigestWorkflowStage, error: unknown): Promise<DigestWorkflowRun> {
    const failed = { ...run, issues: [...run.issues] };
    this.issue(failed, at, errorMessage(error));
    await this.transition(state, run, at === "requesting" ? "uncertain" : "failed", { issues: failed.issues });
    return clone(run);
  }
  private async freeze(run: DigestWorkflowRun, scope: DigestWorkflowScope, refreshWarnings: string[]): Promise<DigestWorkflowInput> {
    const received = await this.ports.collect(clone(scope));
    if (!Array.isArray(received.sources) || received.sources.some(source => !validSource(source)))
      throw Error("The digest source collection contains invalid snapshots.");
    const candidates = received.sources.filter(source => sourceInRange(source, run.range) &&
      (!run.settings.ruleIds.length || run.settings.ruleIds.includes(source.ruleId)));
    let recipe: DigestWorkflowRecipe = { prompt: "", recipe: "digest-excerpts-v1" };
    if (candidates.some(source => source.text.trim()) && run.settings.mode === "ai") {
      if (!this.ports.prepare) throw Error("The digest AI provider is unavailable.");
      recipe = checkedRecipe(await this.ports.prepare(clone(scope)));
    }
    const sources: DigestWorkflowInput["sources"] = [], paths = new Set<string>();
    let length = recipe.prompt.length, omitted = 0;
    for (const { path, ruleId, day, text, hash, changedAt } of [...candidates].sort((a, b) => a.path.localeCompare(b.path))) {
      if (!text.trim()) { omitted++; continue; }
      if (paths.has(path)) throw Error("A transcript appeared more than once in the digest source collection.");
      paths.add(path);
      if (sources.length === MAX_SOURCES || length + text.length > MAX_INPUT) { omitted++; continue; }
      const verified = await sharedHash(text);
      if (hash !== undefined && hash !== verified) throw Error("A transcript changed while the digest input was collected.");
      length += text.length;
      sources.push({ path, ruleId, day, text, hash: verified, ...(changedAt ? { changedAt } : {}) });
    }
    const warnings = [...refreshWarnings, ...(received.warnings ?? [])].map(w => errorMessage(Error(w))).filter(Boolean).slice(0, MAX_SOURCES - 1);
    if (omitted) warnings.push(`${omitted} source(s) were omitted because they were empty or exceeded the digest coverage limit.`);
    const input = { ...scope, ...recipe, sources, warnings };
    return { ...input, hash: await inputFingerprint(input) };
  }
  private async copyPath(run: DigestWorkflowRun): Promise<string> {
    const base = `${run.settings.folder}/${rangeLabel(run.range)} Digest (${run.id.slice(0, 8)}`;
    for (let suffix = 1; suffix <= 100; suffix++) {
      const path = `${base}${suffix === 1 ? "" : `-${suffix}`}).md`;
      if (await this.ports.read(path) === null) return path;
    }
    throw Error("No free recovery copy path is available.");
  }
  private async reuseCompleted(state: DigestWorkflowState, run: DigestWorkflowRun): Promise<void> {
    let recovery: Partial<DigestWorkflowRun> | undefined;
    let damaged = false;
    for (const previous of [...state.runs].reverse()) {
      if (previous.stage !== "complete" || previous.input?.hash !== run.input!.hash ||
          previous.settings.folder !== run.settings.folder || !previous.path) continue;
      if (await sharedHash(previous.generated!) !== previous.generatedHash) {
        damaged = true;
        continue;
      }
      const existing = await this.ports.read(previous.path);
      const response = { generated: previous.generated, generatedHash: previous.generatedHash };
      if (existing === body(previous)) {
        await this.transition(state, run, "complete", { ...response, path: previous.path });
        return;
      }
      recovery ??= { ...response, path: existing === null ? previous.path : undefined };
    }
    if (recovery) {
      const path = recovery.path ?? await this.copyPath(run);
      await this.transition(state, run, "generated", { ...recovery, path });
    } else if (damaged) throw Error("The saved response for this identical digest could not be verified.");
  }
  private async advance(state: DigestWorkflowState, run: DigestWorkflowRun): Promise<DigestWorkflowRun> {
    if (!run.input) {
      const scope = { settings: run.settings, range: run.range };
      let refreshWarnings: string[] = [];
      if (run.settings.refresh !== "none") {
        await this.transition(state, run, "refresh");
        try {
          if (!this.ports.refresh) throw Error("The selected digest refresh is unavailable.");
          refreshWarnings = await this.ports.refresh(clone(scope)) ?? [];
        } catch (error) { return this.failure(state, run, "refresh", error); }
      }
      const range = { ...run.range, through: this.now().toISOString() };
      await this.transition(state, run, "collect", { range });
      let input: DigestWorkflowInput;
      try { input = await this.freeze(run, { settings: run.settings, range }, refreshWarnings); }
      catch (error) { return this.failure(state, run, "collect", error); }
      if (!input.sources.length) {
        await this.transition(state, run, "empty", { input });
        return clone(run);
      }
      await this.transition(state, run, "ready", { input });
    }
    if (run.generated === undefined) {
      try { await this.reuseCompleted(state, run); }
      catch (error) { return this.failure(state, run, "ready", error); }
      if (run.stage === "complete") return clone(run);
    }
    if (run.generated === undefined) {
      const input = run.input!;
      if (state.runs.some(previous => previous !== run && previous.stage === "uncertain" && previous.input?.hash === input.hash))
        return this.failure(state, run, "ready", Error("An identical digest request has an unknown provider outcome. Review that run before requesting again."));
      if (state.runs.some(previous => previous !== run && previous.stage !== "complete" &&
          previous.generated !== undefined && previous.input?.hash === input.hash && previous.settings.folder === run.settings.folder))
        return this.failure(state, run, "ready", Error("An identical digest response is already saved. Retry publication from its run."));
      const base = `${run.settings.folder}/${rangeLabel(run.range)} Digest.md`;
      const previouslyPublished = state.runs.some(previous => previous.stage === "complete" && previous.path === base);
      const path = run.path ?? (previouslyPublished ? await this.copyPath(run) : base);
      await this.transition(state, run, "ready", { path });
      let generated: string;
      if (run.settings.mode === "excerpts") generated = makeExcerpt(input);
      else {
        let acceptingDispatch = true, dispatchStarted = false, dispatch: Promise<void> | undefined;
        try {
          if (!this.ports.generate) throw Error("The digest AI provider is unavailable.");
          generated = await this.ports.generate(clone(input), () => {
            if (!acceptingDispatch || dispatchStarted) throw Error("This digest request has already been dispatched or ended.");
            dispatchStarted = true;
            dispatch = this.transition(state, run, "requesting", { dispatchId: newId() });
            return dispatch;
          });
          if (!dispatch) throw Error("The digest provider did not record dispatch.");
          await dispatch;
          if (typeof generated !== "string" || !generated.trim() || generated.length > MAX_RESPONSE)
            throw Error("The digest provider returned an empty or oversized response.");
        } catch (error) {
          if (dispatch) await dispatch;
          return this.failure(state, run, dispatchStarted ? "requesting" : "ready", error);
        } finally { acceptingDispatch = false; }
      }
      // Keep a returned paid response available for recovery in this engine
      // until the generated stage has been written and verified.
      if (run.settings.mode === "ai") this.unsavedResponse = {
        id: run.id, inputHash: input.hash, path, dispatchId: run.dispatchId!, text: generated,
      };
      await this.transition(state, run, "generated", { generated, generatedHash: await sharedHash(generated) });
      this.unsavedResponse = undefined;
    }
    await this.transition(state, run, "publish");
    try {
      if (await sharedHash(run.generated!) !== run.generatedHash) throw Error("The saved digest response fingerprint changed.");
      const path = run.path!, text = body(run);
      const existing = await this.ports.read(path);
      if (existing !== null && existing !== text) throw Error("A different note already uses this digest path. Recover to a copy to preserve it.");
      if (existing === null) {
        try { await this.ports.create(path, text); }
        catch (error) { if (await this.ports.read(path) !== text) throw error; }
      }
      if (await this.ports.read(path) !== text) throw Error("The digest note could not be verified after writing.");
    } catch (error) { return this.failure(state, run, "publish", error); }
    await this.transition(state, run, "complete");
    return clone(run);
  }
}
