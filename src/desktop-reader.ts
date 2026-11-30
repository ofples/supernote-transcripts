import type { FileHandle } from "fs/promises";
import type { Stats } from "fs";
import { excludedRelative } from "./reconcile.mjs";
import { openByteNotebook } from "./reader";
import type { ByteSource } from "./reader-support/stream";
import type { NotebookCheckOptions, OpenNotebook, ReadOnlySource } from "./types";

/** Only read operations are exposed to this adapter. Node is loaded when the
 * desktop source is constructed, so mobile plugin loading does not load fs. */
export interface DesktopReadFS {
  lstat(path: string): Promise<Stats>;
  stat(path: string): Promise<Stats>;
  realpath?(path: string): Promise<string>;
  readdir(path: string): Promise<string[]>;
  open(path: string, flags: "r"): Promise<FileHandle>;
}

export function normalizeDesktopSource(value: string): string {
  if (!value || /[\u0000-\u001f]/.test(value))
    throw new Error("Invalid desktop source path.");
  const path = value.replace(/\\/g, "/");
  if (path.split("/").some((p) => p === "." || p === ".."))
    throw new Error("Invalid desktop source path.");
  if (path.startsWith("//")) {
    if (!/^\/\/[^/:?*<>|]+\/[^/:?*<>|]+(?:\/|$)/.test(path))
      throw new Error("Choose an absolute local folder or network share.");
  } else if (!path.startsWith("/") && !/^[A-Za-z]:\//.test(path)) {
    throw new Error("Choose an absolute local source path.");
  }
  const clean = path.replace(/\/+$/, "");
  return clean === "" ? "/" : /^[A-Za-z]:$/.test(clean) ? clean + "/" : clean;
}

// Cloud file providers can update ctime while hydrating a file for reading.
const revisionOf = (s: Stats) => `${s.mtimeMs}:${s.size}:${s.ino}`;
const MAX_BLOCK = 64 * 1024 * 1024;

export async function desktopDocumentRevision(fs: DesktopReadFS, input: string): Promise<string> {
  const stat = await fs.stat(normalizeDesktopSource(input));
  if (!stat.isFile()) throw new Error("Selected source is not a regular file.");
  return revisionOf(stat);
}

export async function readDesktopDocument(fs: DesktopReadFS, input: string, maximumBytes: number) {
  const path = normalizeDesktopSource(input);
  const selected = await fs.stat(path);
  if (!selected.isFile()) throw new Error("Selected source is not a regular file.");
  if (selected.size === 0 || selected.size > maximumBytes)
    throw new Error(`Choose a non-empty document under ${Math.floor(maximumBytes / 1048576)} MB.`);
  const handle = await fs.open(path, "r");
  try {
    const revision = revisionOf(selected);
    if (revisionOf(await handle.stat()) !== revision) throw new Error("Source changed before reading.");
    const bytes = new Uint8Array(selected.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, Math.min(1048576, bytes.length - offset), offset);
      if (!bytesRead) throw new Error("Source ended before its expected size.");
      offset += bytesRead;
    }
    if (revisionOf(await handle.stat()) !== revision || await desktopDocumentRevision(fs, path) !== revision)
      throw new Error("Source changed while reading.");
    return { bytes, revision };
  } finally {
    await handle.close();
  }
}

/** Reads only the requested length-prefixed blocks. No notebook-sized buffer
 * or file handle survives a read operation; handles are always opened with r. */
export class DesktopRangeFile implements ByteSource {
  private readBytes = 0;
  constructor(
    public size: number,
    private path: string,
    private fs: DesktopReadFS,
    private revision: string,
    private progress?: (bytes: number, size: number) => void,
  ) {}

  private async withFile<T>(read: (handle: FileHandle) => Promise<T>): Promise<T> {
    const handle = await this.fs.open(this.path, "r");
    try {
      if (revisionOf(await handle.stat()) !== this.revision)
        throw new Error("Notebook changed before reading.");
      const result = await read(handle);
      if (revisionOf(await handle.stat()) !== this.revision)
        throw new Error("Notebook changed while reading.");
      return result;
    } finally {
      await handle.close();
    }
  }

  private async range(handle: FileHandle, offset: number, length: number) {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
        offset < 0 || length < 0 || offset + length > this.size)
      throw new Error("Invalid notebook byte range.");
    const bytes = new Uint8Array(length);
    let read = 0;
    while (read < length) {
      const result = await handle.read(bytes, read, Math.min(length - read, 1024 * 1024), offset + read);
      if (!result.bytesRead) throw new Error("Notebook byte range ended early.");
      read += result.bytesRead;
      this.readBytes += result.bytesRead;
      this.progress?.(this.readBytes, this.size);
    }
    return bytes;
  }

  head() { return this.withFile((handle) => this.range(handle, 0, 24)); }
  tail() { return this.withFile((handle) => this.range(handle, this.size - 4, 4)); }

  async scan(addresses: number[], consume: (address: number, bytes: Uint8Array) => Promise<void> | void) {
    const sorted = [...new Set(addresses.filter((a) => a !== 0))].sort((a, b) => a - b);
    for (const address of sorted)
      if (!Number.isSafeInteger(address) || address < 24 || address + 4 > this.size)
        throw new Error("Invalid notebook block address.");
    if (!sorted.length) return;
    await this.withFile(async (handle) => {
      for (let i = 0; i < sorted.length; i++) {
        const address = sorted[i];
        const header = await this.range(handle, address, 4);
        const length = new DataView(header.buffer).getUint32(0, true);
        if (length > MAX_BLOCK || address + 4 + length > this.size)
          throw new Error("Notebook contains an invalid or excessively large individual page block.");
        if (i + 1 < sorted.length && sorted[i + 1] < address + 4 + length)
          throw new Error("Overlapping notebook blocks.");
        await consume(address, await this.range(handle, address + 4, length));
      }
    });
  }
}

const unresolvedLinkCodes = new Set(["ENOENT", "ELOOP", "ENOTDIR"]);

async function statDesktopEntry(fs: DesktopReadFS, path: string): Promise<Stats | undefined> {
  try {
    return await fs.stat(path);
  } catch (error) {
    if (unresolvedLinkCodes.has((error as NodeJS.ErrnoException)?.code ?? "") &&
        (await fs.lstat(path)).isSymbolicLink()) return undefined;
    throw error;
  }
}

export async function listDesktopDocuments(
  fs: DesktopReadFS,
  folder: string,
  recursive: boolean,
  exclude: string[],
  matches: (path: string) => boolean,
  unsupportedFileMessage = "Choose a supported file or a folder.",
) {
  const root = normalizeDesktopSource(folder);
  const out: { path: string; size: number; mtime: number }[] = [];
  const rootStat = await fs.stat(root);
  if (rootStat.isFile()) {
    if (!matches(root)) throw new Error(unsupportedFileMessage);
    return excludedRelative(root.split("/").pop()!, exclude) ? [] :
      [{ path: root, size: rootStat.size, mtime: rootStat.mtimeMs }];
  }
  if (!rootStat.isDirectory())
    throw new Error("Selected source has an unsupported filesystem type.");

  const directoryIdentity = async (path: string, stat: Stats) => {
    if (fs.realpath) return fs.realpath(path);
    return Number.isSafeInteger(stat.ino) && stat.ino > 0 ? `${stat.dev}:${stat.ino}` : undefined;
  };
  const visited = new Set<string>();
  const linkedDirectories: { path: string; relative: string; depth: number; stat: Stats }[] = [];
  const walk = async (path: string, relative: string, depth: number, stat: Stats) => {
    if (recursive) {
      const key = await directoryIdentity(path, stat);
      if (key && visited.has(key)) return;
      if (key) visited.add(key);
    }
    if (depth > 64) throw new Error("Source nesting exceeds the safe scan depth.");
    // Sorted traversal gives external targets a stable alias across scans.
    for (const name of (await fs.readdir(path)).sort()) {
      if (!name || /[/\\\u0000-\u001f]/.test(name) || name === "." || name === "..")
        throw new Error("Invalid source directory entry.");
      if (name.startsWith(".")) continue;
      const rel = relative ? relative + "/" + name : name;
      if (excludedRelative(rel, exclude)) continue;
      const next = path.replace(/\/+$/, "") + "/" + name;
      const entry = await statDesktopEntry(fs, next);
      if (!entry) continue;
      if (entry.isDirectory()) {
        if (!recursive) continue;
        if ((await fs.lstat(next)).isSymbolicLink())
          linkedDirectories.push({ path: next, relative: rel, depth: depth + 1, stat: entry });
        else
          await walk(next, rel, depth + 1, entry);
      } else if (entry.isFile() && matches(next)) {
        out.push({ path: next, size: entry.size, mtime: entry.mtimeMs });
      }
    }
  };
  // Finish the direct tree before following aliases so a new junction cannot
  // hide an existing notebook path and make its transcript look missing.
  await walk(root, "", 0, rootStat);
  for (const link of linkedDirectories) await walk(link.path, link.relative, link.depth, link.stat);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export class DesktopReadOnlySource implements ReadOnlySource {
  constructor(
    private fs: DesktopReadFS = require("fs").promises,
    private progress?: (stage: string, detail: string) => void,
  ) {}

  list(folder: string, recursive: boolean, exclude: string[]) {
    return listDesktopDocuments(this.fs, folder, recursive, exclude, path => /\.note$/i.test(path),
      "Selected source is not a notebook or folder.");
  }

  revision(path: string) {
    return desktopDocumentRevision(this.fs, path);
  }

  async open(path: string, options?: NotebookCheckOptions): Promise<OpenNotebook> {
    return this.openInternal(path, undefined, options);
  }
  async preview(path: string, page: number): Promise<string> {
    const opened = await this.openInternal(path, page);
    try { return await opened.render(page); } finally { opened.close(); }
  }
  private async openInternal(path: string, previewPage?: number, checkOptions?: NotebookCheckOptions): Promise<OpenNotebook> {
    path = normalizeDesktopSource(path);
    if (!path.toLowerCase().endsWith(".note"))
      throw new Error("Selected source is not a notebook.");
    const stat = await this.fs.stat(path);
    if (!stat.isFile()) throw new Error("Selected source is not a regular notebook.");
    const revision = revisionOf(stat);
    let pass = "Reading notebook";
    const name = path.split("/").pop();
    const report = (detail: string) => {
      pass = detail;
      this.progress?.("Reading notebook", `${name} - ${detail}`);
    };
    const bytes = new DesktopRangeFile(stat.size, path, this.fs, revision, (read) =>
      this.progress?.("Reading notebook", `${name} - ${pass}: ${(read / 1048576).toFixed(1)} MB read`));
    return openByteNotebook(path, revision, bytes, () => this.revision(path), this.progress, report, previewPage, checkOptions);
  }
}
