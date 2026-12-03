import type { PromptFileRef } from "./extension-api";
/** File-backed prompt notes. All vault access is injected so this module never
 * depends on Obsidian, settings storage, or a recognition provider. */
export type PromptFileScope = "recognition" | "cleanup" | "diagram";
export type PromptFileKind = PromptFileScope | "digest";
export type PromptScope = PromptFileScope;
export type { PromptFileRef } from "./extension-api";
export interface PromptFileEntry { id?: string; path: string; name: string; scope: PromptFileKind; text: string; hash: string }
export type ResolvedPromptFile = PromptFileEntry;
export type PromptFile = PromptFileEntry;
export interface PromptFilesPort {
  getSnapshot(): Promise<{ folder: string; files: PromptFileEntry[]; allFiles?: Array<{ path: string; name: string }>; issues?:Array<{path:string;message:string}>; defaults: Partial<Record<PromptFileKind, PromptFileRef>> }>;
  create(scope: PromptFileKind, name?: string): Promise<PromptFileRef>;
  choose(scope: PromptFileKind, path: string, ruleId?: string): Promise<void>;
  open(path: string): Promise<void>;
  moveLibrary(folder: string): Promise<void>;
}
export interface PromptFileIO {
  list(root: string): Promise<{ files: string[]; folders?: string[] }>;
  read(path: string): Promise<string | null>;
  exists(path: string): Promise<boolean>;
  create(path: string, text: string): Promise<void>;
  write(path: string, text: string): Promise<void>;
}
export interface PromptFileOptions {
  root?: string;
  parseYaml?: (yaml: string) => unknown;
  parseFrontmatter?: (yaml: string) => unknown;
  id?: () => string;
  maxFiles?: number;
  maxTotalChars?: number;
}
const MAX_PROMPT_CHARS = 20_000;
const MAX_FILE_CHARS = 24_000;
const DEFAULT_ROOT = "_supernote/Prompts";
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const SAFE_NAME = (s: string) => !!s && s.length <= 180 && !/[\\/:*?"<>|\x00-\x1f]/.test(s) && s !== "." && s !== "..";
const validPath = (p: string) => !!p && p.length < 1024 && !p.startsWith("/") && !p.includes("\\") &&
  !/[\x00-\x1f]/.test(p) && p.split("/").every(x => !!x && x !== "." && x !== "..");

async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}

/** Parse only our flat fields from frontmatter. A host YAML parser can be
 * injected when available; user body text is always sliced byte-for-byte. */
function flatYaml(yaml: string): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);
  for (const line of yaml.split(/\r?\n/)) {
    const match = /^(supernote_prompt|kind|id|legacy_id|legacy_revision):\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    result[match[1]] = value;
  }
  return result;
}

function splitMarkdown(raw: string, parseYaml: (yaml: string) => unknown): { metadata: Record<string, unknown>; body: string } {
  if (!raw.startsWith("---\n") && !raw.startsWith("---\r\n")) return { metadata: {}, body: raw };
  const firstEnd = raw.indexOf("\n");
  const close = /\r?\n---(?:\r?\n|$)/g;
  close.lastIndex = firstEnd;
  const found = close.exec(raw);
  if (!found) throw Error("Prompt note frontmatter is not closed.");
  const yaml = raw.slice(firstEnd + 1, found.index);
  let parsed: unknown;
  try { parsed = parseYaml(yaml); } catch { throw Error("Prompt note frontmatter could not be parsed safely."); }
  const metadata = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  return { metadata, body: raw.slice(found.index + found[0].length) };
}

function kind(value: unknown): PromptFileKind | undefined {
  return value === "recognition" || value === "cleanup" || value === "diagram" || value === "digest" ? value : undefined;
}
function nameFor(path: string): string { return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, ""); }
function frontmatter(kind: PromptFileKind, id: string): string { return `---\nsupernote_prompt: 1\nkind: ${kind}\nid: ${id}\n---\n`; }

export class PromptFiles {
  readonly root: string;
  readonly issues:Array<{path:string;message:string}>=[];
  private readonly parseYaml: (yaml: string) => unknown;
  private readonly makeId: () => string;
  private readonly maxFiles: number;
  private readonly maxTotalChars: number;
  constructor(private readonly io: PromptFileIO, options: PromptFileOptions = {}) {
    this.root = options.root ?? DEFAULT_ROOT;
    if (!validPath(this.root)) throw Error("Prompt folder path is invalid.");
    this.parseYaml = options.parseFrontmatter ?? options.parseYaml ?? flatYaml;
    this.makeId = options.id ?? (() => crypto.randomUUID());
    this.maxFiles = options.maxFiles ?? 1_000;
    this.maxTotalChars = options.maxTotalChars ?? 2_000_000;
  }

  /** Enumerate Markdown notes recursively with strict scan bounds. */
  async index(): Promise<PromptFile[]> {
    this.issues.length=0;
    const files: string[] = [], queue = [this.root]; let visited = 0;
    while (queue.length) {
      const folder = queue.shift()!;
      if (++visited > this.maxFiles) throw Error("Prompt folder contains too many files to scan safely.");
      const listing = await this.io.list(folder);
      for (const path of [...listing.files, ...(listing.folders ?? [])]) {
        if (!path.startsWith(folder + "/") || path.slice(folder.length + 1).includes("/") || !validPath(path))
          throw Error("Vault returned an unsafe prompt path.");
      }
      files.push(...listing.files.filter(path => /\.md$/i.test(path)));
      if (files.length > this.maxFiles) throw Error("Prompt folder contains too many notes to scan safely.");
      queue.push(...(listing.folders ?? []));
    }
    const result: PromptFile[] = []; let total = 0;
    for (const path of files.sort((a, b) => a.localeCompare(b))) {
      const raw = await this.io.read(path);
      if (raw === null) continue;
      total += raw.length;
      if (raw.length > MAX_FILE_CHARS || total > this.maxTotalChars) throw Error("Prompt folder is too large to scan safely.");
      let parsed:ReturnType<typeof splitMarkdown>;
      try{parsed=splitMarkdown(raw,this.parseYaml);}catch(error){this.issues.push({path,message:error instanceof Error?error.message:"Prompt metadata is invalid."});continue;}
      const { metadata, body }=parsed;
      const isManaged = metadata.supernote_prompt === 1 || metadata.supernote_prompt === "1";
      // Ordinary Markdown notes are usable without metadata. If marked as a
      // prompt, require a recognized kind so malformed notes cannot be run.
      if (metadata.supernote_prompt !== undefined && !isManaged){this.issues.push({path,message:"Use supernote_prompt: 1 for a managed prompt."});continue;}
      const category = isManaged ? kind(metadata.kind) : "recognition";
      if (!category || !body.trim() || body.length > MAX_PROMPT_CHARS){this.issues.push({path,message:"Choose a valid prompt category and nonempty instructions within 20,000 characters."});continue;}
      const id = isManaged && typeof metadata.id === "string" && SAFE_ID.test(metadata.id) ? metadata.id : undefined;
      result.push({ ...(id ? { id } : {}), path, name: nameFor(path), scope: category, text: body, hash: await sha256(body) });
    }
    return result;
  }
  async list(scope?: PromptFileKind): Promise<PromptFile[]> { const all = await this.index(); return scope ? all.filter(p => p.scope === scope) : all; }
  async listMarkdown(root = this.root): Promise<string[]> {
    if (!validPath(root)) throw Error("Prompt folder path is invalid.");
    const files: string[] = [], queue = [root]; let visited = 0;
    while (queue.length) {
      const folder = queue.shift()!;
      if (++visited > this.maxFiles) throw Error("Folder contains too many files to scan safely.");
      const listing = await this.io.list(folder);
      for (const path of [...listing.files, ...(listing.folders ?? [])]) {
        if (!path.startsWith(folder + "/") || path.slice(folder.length + 1).includes("/") || !validPath(path)) throw Error("Vault returned an unsafe Markdown path.");
      }
      files.push(...listing.files.filter(path => /\.md$/i.test(path)));
      if (files.length > this.maxFiles) throw Error("Folder contains too many notes to scan safely.");
      queue.push(...(listing.folders ?? []));
    }
    return files.sort((a, b) => a.localeCompare(b));
  }
  async read(path: string, requestedScope?: PromptFileKind): Promise<PromptFile> {
    if (!validPath(path) || !/\.md$/i.test(path)) throw Error("Choose an ordinary Markdown note.");
    const raw = await this.io.read(path);
    if (raw === null) throw Error("The selected prompt note is unavailable.");
    if (raw.length > MAX_FILE_CHARS) throw Error("The selected prompt note is too large.");
    const { metadata, body } = splitMarkdown(raw, this.parseYaml);
    const isManaged = metadata.supernote_prompt === 1 || metadata.supernote_prompt === "1";
    if (metadata.supernote_prompt !== undefined && !isManaged) throw Error("The selected note is not marked as a prompt.");
    const category = isManaged ? kind(metadata.kind) : requestedScope ?? "recognition";
    if (!category || !body.trim() || body.length > MAX_PROMPT_CHARS) throw Error("The selected prompt note is invalid or exceeds 20,000 characters.");
    if (requestedScope && category !== requestedScope) throw Error("The selected prompt belongs to a different category.");
    const id = isManaged && typeof metadata.id === "string" && SAFE_ID.test(metadata.id) ? metadata.id : undefined;
    return { ...(id ? { id } : {}), path, name: nameFor(path), scope: category, text: body, hash: await sha256(body) };
  }
  async resolve(ref: PromptFileRef, requestedScope?: PromptFileKind): Promise<PromptFile> {
    if (!ref || typeof ref !== "object") throw Error("Choose a prompt note.");
    let note: PromptFile;
    if (ref.path) {
      try { note = await this.read(ref.path, requestedScope); }
      catch (error) {
        if (!ref.id || !/unavailable/i.test(String(error))) throw error;
        const matches = (await this.index()).filter(item => item.id === ref.id);
        if(this.issues.length)throw Error("Fix invalid library notes before recovering a moved prompt by ID.");
        if (matches.length > 1) throw Error("The selected prompt ID appears in more than one note.");
        if (!matches.length) throw Error("The selected prompt note is unavailable.");
        note = matches[0];
        if (requestedScope && note.scope !== requestedScope) throw Error("The selected prompt belongs to a different category.");
      }
    }
    else {
      if (!ref.id || !SAFE_ID.test(ref.id)) throw Error("The selected prompt reference is invalid.");
      const matches = (await this.index()).filter(item => item.id === ref.id);
      if(this.issues.length)throw Error("Fix invalid library notes before recovering a prompt by ID.");
      if (!matches.length) throw Error("The selected prompt note is unavailable.");
      if (matches.length > 1) throw Error("The selected prompt ID appears in more than one note.");
      note = matches[0];
    }
    if (ref.id && note.id !== ref.id) throw Error("The selected prompt note changed identity. Review the prompt selection.");
    if (requestedScope && note.scope !== requestedScope) throw Error("The selected prompt belongs to a different category.");
    return note;
  }
  async create(input: { name: string; kind: PromptFileKind; text: string }): Promise<PromptFile> {
    if (!input || !SAFE_NAME(input.name) || !kind(input.kind) || typeof input.text !== "string" || !input.text.trim() || input.text.length > MAX_PROMPT_CHARS)
      throw Error("Enter a valid prompt name, category, and non-empty text up to 20,000 characters.");
    const id = this.makeId();
    if (!SAFE_ID.test(id)) throw Error("Prompt ID generator returned an invalid ID.");
    const path = `${this.root}/${input.name}.md`;
    if (await this.io.exists(path)) throw Error("A note with that prompt name already exists.");
    const contents = frontmatter(input.kind, id) + input.text;
    try { await this.io.create(path, contents); }
    catch (error) {
      // Recover create-after-write failures by accepting only our exact bytes.
      if (!await this.io.exists(path) || await this.io.read(path) !== contents) throw error;
    }
    return this.read(path);
  }
  /** Create missing notes once. Never replace an existing note, even on retry. */
  async migrate(entries: Array<{ id: string; name: string; scope: PromptFileKind; text: string; revision?: number }>): Promise<Record<string, PromptFileRef>> {
    const migrated: Record<string, PromptFileRef> = Object.create(null);
    const existing=await this.index();
    const histories = new Map<string, typeof entries>();
    for (const entry of entries) histories.set(entry.id, [...(histories.get(entry.id) ?? []), entry]);
    for (const entry of entries) {
      if (!entry || !SAFE_ID.test(entry.id) || !SAFE_NAME(entry.name) || !kind(entry.scope) ||
          typeof entry.text !== "string" || !entry.text.trim() || entry.text.length > MAX_PROMPT_CHARS) throw Error("Legacy prompt data is invalid.");
      const history = histories.get(entry.id)!;
      const revision = entry.revision ?? history.indexOf(entry) + 1;
      if (!Number.isSafeInteger(revision) || revision < 1) throw Error("Legacy prompt revision is invalid.");
      const fileId = `legacy-${await sha256(`${entry.id}@${revision}`).then(hash => hash.slice(0, 24))}`;
      const imported=existing.filter(note=>note.id===fileId);
      if(imported.length>1)throw Error("An imported prompt ID appears in more than one note. Resolve its duplicate before continuing migration.");
      if(imported.length===1){
        if(imported[0].scope!==entry.scope)throw Error("An imported prompt changed category. Review its frontmatter before continuing migration.");
        migrated[`${entry.id}@${revision}`]={path:imported[0].path,id:fileId};continue;
      }
      const suffix = history.length > 1 ? ` v${revision}` : "";
      const name = `${entry.name}${suffix}`;
      const basePath = `${this.root}/${entry.scope}/${name}.md`;
      const isThisRevision = async (candidate: string): Promise<boolean> => {
        if (!await this.io.exists(candidate)) return false;
        const existing = await this.io.read(candidate);
        if (existing === null) throw Error("A legacy prompt destination disappeared during migration.");
        const { metadata } = splitMarkdown(existing, this.parseYaml);
        return metadata.legacy_id === entry.id && Number(metadata.legacy_revision) === revision && metadata.id === fileId;
      };
      let path = basePath;
      if (await this.io.exists(path)) {
        if (await isThisRevision(path)) { migrated[`${entry.id}@${revision}`] = { path, id: fileId }; continue; }
        const marker = (await sha256(`${entry.id}@${revision}`)).slice(0, 20);
        path = "";
        for (let collision = 1; collision <= 1000; collision++) {
          const candidate = `${this.root}/${entry.scope}/${name} [${marker}${collision === 1 ? "" : `-${collision}`}].md`;
          if (!await this.io.exists(candidate)) { path = candidate; break; }
          if (await isThisRevision(candidate)) { path = candidate; break; }
        }
        if (!path) throw Error("Could not find an unused destination for the legacy prompt without replacing an existing note.");
        if (await isThisRevision(path)) { migrated[`${entry.id}@${revision}`] = { path, id: fileId }; continue; }
      }
      const contents = `---\nsupernote_prompt: 1\nkind: ${entry.scope}\nid: ${fileId}\nlegacy_id: ${JSON.stringify(entry.id)}\nlegacy_revision: ${revision}\n---\n` + entry.text;
      try { await this.io.create(path, contents); }
      catch (error) { if (!await this.io.exists(path) || await this.io.read(path) !== contents) throw error; }
      migrated[`${entry.id}@${revision}`] = { path, id: fileId };
    }
    return migrated;
  }
}

export const PROMPT_FILES_DEFAULT_ROOT = DEFAULT_ROOT;
