import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/desktop-reader.ts", "src/reader.ts"],
  outdir: "unused", bundle: true, platform: "node", format: "esm", write: false,
});
const load = (file) => import("data:text/javascript;base64," + Buffer.from(file.text).toString("base64"));
const { DesktopReadOnlySource, DesktopRangeFile, desktopDocumentRevision, listDesktopDocuments,
  normalizeDesktopSource, readDesktopDocument } =
  await load(bundle.outputFiles.find((f) => f.path.endsWith("desktop-reader.js")));
const { AndroidReadOnlySource } = await load(bundle.outputFiles.find((f) => /[\\/]reader\.js$/.test(f.path)));

function notebook({ order = [0, 1], hidden = false } = {}) {
  const chunks = [Buffer.alloc(24)];
  chunks[0].write("noteSN_FILE_VER_20260016");
  let offset = 24;
  const block = (data) => {
    const bytes = typeof data === "string" ? Buffer.from(data) : data;
    const b = Buffer.alloc(bytes.length + 4);
    b.writeUInt32LE(bytes.length); bytes.copy(b, 4);
    const address = offset; offset += b.length; chunks.push(b); return address;
  };
  const header = block("<APPLY_EQUIPMENT:N6>");
  const ink = Buffer.alloc(Math.ceil(1404 * 1872 / 128) * 2);
  for (let i = 0, left = 1404 * 1872; left; i += 2) {
    const count = Math.min(left, 128); ink[i] = 0x61; ink[i + 1] = count - 1; left -= count;
  }
  const pages = ["one", "two"].map((id) => {
    const bitmap = block(ink);
    const layer = block(`<LAYERNAME:MAINLAYER><LAYERBITMAP:${bitmap}>`);
    return block(`<PAGEID:${id}><MAINLAYER:${layer}><LAYERSEQ:MAINLAYER>` +
      (hidden ? `<LAYERINFO:[{"layerId"#0,"isVisible"#false,"isDeleted"#false}]>` : ""));
  });
  const footer = block(`<FILE_FEATURE:${header}>` + order.map((p, i) => `<PAGE${i + 1}:${pages[p]}>`).join(""));
  const tail = Buffer.alloc(4); tail.writeUInt32LE(footer); chunks.push(tail);
  return Buffer.concat(chunks);
}
async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), "nomad-desktop-reader-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return normalizeDesktopSource(root);
}
const digest = (b) => createHash("sha256").update(b).digest("hex");
const statRevision = (s) => `${s.mtimeMs}:${s.size}:${s.ino}`;

test("absolute Windows, UNC and POSIX paths normalize without accepting traversal or relative paths", () => {
  assert.equal(normalizeDesktopSource("C:\\Cloud Files\\Notes\\"), "C:/Cloud Files/Notes");
  assert.equal(normalizeDesktopSource("C:\\"), "C:/");
  assert.equal(normalizeDesktopSource("\\\\server\\share\\Notes"), "//server/share/Notes");
  assert.equal(normalizeDesktopSource("/"), "/");
  for (const path of ["Notes", "C:Notes", "C:/Notes/../Other", "//server", "//?/C:/Notes", "/notes/./one", "C:/bad\0"]) {
    assert.throws(() => normalizeDesktopSource(path), /absolute|Invalid/);
  }
});

test("desktop scans current-vault or external folders, honors exclusions and propagates incomplete inventory", async (t) => {
  const root = await fixture(t);
  await fs.mkdir(root + "/Branch"); await fs.mkdir(root + "/Archive"); await fs.mkdir(root + "/.hidden");
  for (const name of ["one.note", "skip.note", "Branch/two.NOTE", "Archive/old.note", ".hidden/private.note", "other.txt"])
    await fs.writeFile(root + "/" + name, "fixture");
  const visited = [];
  const source = new DesktopReadOnlySource({
    ...fs,
    readdir: (path) => { visited.push(path); return fs.readdir(path); },
  });
  assert.deepEqual((await source.list(root, false, [])).map((x) => x.path), [root + "/one.note", root + "/skip.note"]);
  assert.deepEqual((await source.list(root, true, ["Archive", "skip.note"])).map((x) => x.path), [root + "/Branch/two.NOTE", root + "/one.note"]);
  assert.ok(!visited.includes(root + "/Archive"));
  assert.deepEqual((await source.list(root + "/one.note", true, [])).map((x) => x.path), [root + "/one.note"]);
  assert.deepEqual(await source.list(root + "/one.note", true, ["one.note"]), []);
  await assert.rejects(source.list(root + "/other.txt", false, []), /not a notebook/);
  const broken = new DesktopReadOnlySource({ ...fs, readdir: async () => { throw Error("Cloud folder unavailable"); } });
  await assert.rejects(broken.list(root, true, []), /Cloud folder unavailable/);
});

test("desktop and Android share page identities, fingerprints and native visible rendering without writing sources", async (t) => {
  const root = await fixture(t), path = root + "/one.note", bytes = notebook();
  await fs.writeFile(path, bytes);
  const before = await fs.stat(path), flags = [];
  const desktop = new DesktopReadOnlySource({ ...fs, open: (path, flag) => { flags.push(flag); return fs.open(path, flag); } });
  const android = new AndroidReadOnlySource({
    stat: async () => ({ type: "file", size: bytes.length, mtime: 1 }), readdir: async () => [], getUri: () => "fixture",
  }, undefined, async () => new Response(bytes));
  const a = await desktop.open(path), b = await android.open("/storage/emulated/0/Note/one.note");
  assert.deepEqual(a.descriptor.pages, b.descriptor.pages);
  assert.equal(await a.render(1), await b.render(1));
  a.close(); b.close();
  await assert.rejects(a.render(1), /closed/);
  assert.equal(digest(await fs.readFile(path)), digest(bytes));
  const after = await fs.stat(path);
  assert.equal(after.mtimeMs, before.mtimeMs); assert.equal(after.ctimeMs, before.ctimeMs);
  assert.ok(flags.length > 0 && flags.every((f) => f === "r"));
});

test("reorder preserves page identities and edits during open prevent stale rendering", async (t) => {
  const root = await fixture(t), path = root + "/one.note";
  await fs.writeFile(path, notebook());
  const source = new DesktopReadOnlySource(fs), old = await source.open(path);
  const before = await fs.stat(path);
  await fs.writeFile(path, notebook({ order: [1, 0] }));
  // Same-size writes can share the filesystem's observable timestamp tick on
  // Windows. Give this mutation a distinct revision without relying on sleeps.
  await fs.utimes(path, before.atime, new Date(before.mtimeMs + 2000));
  assert.notEqual(await source.revision(path), old.descriptor.revision);
  const reordered = await source.open(path);
  assert.deepEqual(reordered.descriptor.pages.map((p) => p.id), old.descriptor.pages.map((p) => p.id).reverse());
  assert.equal(reordered.descriptor.pages[0].fingerprint, old.descriptor.pages[1].fingerprint);
  await assert.rejects(old.render(1), /changed/);
  old.close(); reordered.close();
});

test("desktop reader accepts automatic check options and reports its explicit bitmap coverage", async (t) => {
  const root = await fixture(t), path = root + "/one.note";
  await fs.writeFile(path, notebook());
  const source = new DesktopReadOnlySource(fs);
  const baseline = await source.open(path, { mode: "new", recentPages: 0, previous: [] });
  assert.equal(baseline.descriptor.checkMode, "all");
  assert.equal(baseline.descriptor.checkedPageIds.length, 2);
  const next = await source.open(path, { mode: "new", recentPages: 0, previous: baseline.descriptor.pages });
  assert.equal(next.descriptor.checkMode, "new");
  assert.deepEqual(next.descriptor.checkedPageIds, []);
  assert.deepEqual(next.descriptor.pages.map(p => p.fingerprint), baseline.descriptor.pages.map(p => p.fingerprint));
  baseline.close(); next.close();
});

test("range reader skips notebook history and closes read handles on malformed blocks", async (t) => {
  const root = await fixture(t), path = root + "/large.note";
  const handle = await fs.open(path, "w");
  await handle.truncate(110 * 1024 * 1024);
  const data = Buffer.from([1, 0, 0, 0, 42]); await handle.write(data, 0, data.length, 24); await handle.close();
  const stat = await fs.stat(path), accesses = [], closed = [];
  const tracked = { ...fs, open: async (path, flags) => {
    assert.equal(flags, "r"); const h = await fs.open(path, flags);
    return { stat: () => h.stat(), read: (...args) => { accesses.push([args[2], args[3]]); return h.read(...args); }, close: async () => { closed.push(true); await h.close(); } };
  } };
  const range = new DesktopRangeFile(stat.size, path, tracked, statRevision(stat));
  let read; await range.scan([24, 24, 0], (_a, bytes) => { read = bytes; });
  assert.deepEqual([...read], [42]); assert.deepEqual(accesses, [[4, 24], [1, 28]]);
  assert.equal(closed.length, 1);
  await assert.rejects(range.scan([25], () => {}), /invalid or excessively/);
  assert.equal(closed.length, 2);
  await assert.rejects(range.scan([23], () => {}), /Invalid notebook block address/);
});

test("source changes during range reads are rejected and handles close", async (t) => {
  const root = await fixture(t), path = root + "/one.note";
  await fs.writeFile(path, notebook());
  const stat = await fs.stat(path); let closed = false, reads = 0;
  const source = new DesktopRangeFile(stat.size, path, { ...fs, open: async (p, flags) => {
    const h = await fs.open(p, flags);
    return { read: (...args) => h.read(...args), stat: async () => {
      // Synthetic metadata changes are deterministic even when the underlying
      // filesystem exposes identical timestamps for operations in one tick.
      const s = await h.stat(); if (reads++) Object.defineProperty(s, "mtimeMs", { value: s.mtimeMs + 2000 }); return s;
    }, close: async () => { closed = true; await h.close(); } };
  } }, statRevision(stat));
  await assert.rejects(source.head(), /changed while reading/); assert.equal(closed, true);
});

test("directory links are followed, and duplicate and cyclic targets are visited once", async (t) => {
  const root = await fixture(t), target = await fixture(t);
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await fs.writeFile(root + "/local.note", notebook());
  await fs.writeFile(target + "/notebook.note", notebook());
  await fs.writeFile(target + "/report.pdf", "PDF fixture");
  await fs.writeFile(target + "/image.png", "Image fixture");
  await fs.symlink(target, root + "/Folder", linkType);
  await fs.symlink(target, root + "/Other", linkType);
  await fs.symlink(root, target + "/Cycle", linkType);

  const source = new DesktopReadOnlySource({
    ...fs, readdir: async (path) => (await fs.readdir(path)).reverse(),
  });
  assert.deepEqual((await source.list(root, true, [])).map(entry => entry.path),
    [root + "/Folder/notebook.note", root + "/local.note"]);
  assert.deepEqual((await source.list(root, false, [])).map(entry => entry.path), [root + "/local.note"]);
  const selected = root + "/Other";
  assert.deepEqual((await source.list(selected, false, [])).map(entry => entry.path), [selected + "/notebook.note"]);
  const opened = await source.open(selected + "/notebook.note");
  try {
    assert.equal(opened.descriptor.pages.length, 2);
    assert.equal(opened.descriptor.revision, await source.revision(target + "/notebook.note"));
  } finally {
    opened.close();
  }

  const matches = path => /\.(pdf|png)$/i.test(path);
  assert.deepEqual((await listDesktopDocuments(fs, root, true, [], matches)).map(entry => entry.path),
    [root + "/Folder/image.png", root + "/Folder/report.pdf"]);
  for (const name of ["report.pdf", "image.png"]) {
    const path = selected + "/" + name;
    assert.deepEqual((await listDesktopDocuments(fs, path, false, [], matches)).map(entry => entry.path), [path]);
    const result = await readDesktopDocument(fs, path, 1024);
    assert.deepEqual(Buffer.from(result.bytes), await fs.readFile(target + "/" + name));
    assert.equal(result.revision, await desktopDocumentRevision(fs, target + "/" + name));
  }
});

test("new sibling and nested directory aliases cannot hide existing direct notebook paths", async (t) => {
  const root = await fixture(t);
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await fs.mkdir(root + "/B");
  await fs.mkdir(root + "/Z");
  await fs.mkdir(root + "/Z/Notes");
  await fs.writeFile(root + "/Z/Notes/old.note", notebook());

  const source = new DesktopReadOnlySource(fs);
  const before = await source.list(root, true, []);
  await fs.symlink(root + "/Z", root + "/A", linkType);
  await fs.symlink(root + "/Z/Notes", root + "/B/Nested", linkType);
  assert.deepEqual(await source.list(root, true, []), before);
  assert.deepEqual(before.map(entry => entry.path), [root + "/Z/Notes/old.note"]);
  assert.deepEqual((await source.list(root + "/A", true, [])).map(entry => entry.path),
    [root + "/A/Notes/old.note"]);
  assert.deepEqual((await source.list(root, true, ["Z"])).map(entry => entry.path),
    [root + "/A/Notes/old.note"]);
});

test("linked files work as selected roots and only verified unresolved links are skipped", async (t) => {
  const root = await fixture(t), target = await fixture(t);
  const paths = new Map([
    [root + "/Alias.note", target + "/Real.note"],
    [root + "/Alias.pdf", target + "/Real.pdf"],
    [root + "/Dangling.note", null],
    [root + "/Loop.note", null],
  ]);
  await fs.writeFile(target + "/Real.note", notebook());
  await fs.writeFile(target + "/Real.pdf", "PDF fixture");
  const followed = path => paths.get(path) ?? path;
  const linked = {
    ...fs,
    lstat: path => paths.has(path) ? Promise.resolve({ isSymbolicLink: () => true }) : fs.lstat(path),
    stat: path => paths.get(path) === null ?
      Promise.reject(Object.assign(new Error("Unresolved link"), {
        code: path.endsWith("/Loop.note") ? "ELOOP" : "ENOENT",
      })) : fs.stat(followed(path)),
    readdir: path => path === root ? Promise.resolve([...paths.keys()].map(p => p.split("/").pop())) : fs.readdir(path),
    open: (path, flag) => fs.open(followed(path), flag),
  };
  const source = new DesktopReadOnlySource(linked);
  const alias = root + "/Alias.note";
  assert.deepEqual((await source.list(root, true, [])).map(entry => entry.path), [alias]);
  assert.deepEqual((await source.list(alias, false, [])).map(entry => entry.path), [alias]);
  await assert.rejects(source.list(root + "/Dangling.note", false, []), {code: "ENOENT"});
  const opened = await source.open(alias);
  try { assert.equal(opened.descriptor.revision, await source.revision(target + "/Real.note")); }
  finally { opened.close(); }
  const pdf = root + "/Alias.pdf";
  assert.deepEqual((await listDesktopDocuments(linked, pdf, false, [], p => p.endsWith(".pdf"))).map(entry => entry.path), [pdf]);
  assert.equal((await readDesktopDocument(linked, pdf, 1024)).revision,
    await desktopDocumentRevision(linked, target + "/Real.pdf"));
});

test("scan rejects missing regular entries, access errors and partial directory reads", async (t) => {
  const root = await fixture(t);
  await fs.writeFile(root + "/Regular.note", notebook());
  await fs.mkdir(root + "/Folder");
  const failAt = (fn, target, code) => async path => {
    if (path === target) throw Object.assign(new Error(code), { code });
    return fn(path);
  };
  for (const [method, target, code] of [
    ["stat", "/Regular.note", "ENOENT"],
    ["stat", "/Regular.note", "EACCES"],
    ["stat", "/Folder", "EPERM"],
    ["readdir", "/Folder", "EACCES"],
    ["realpath", "/Folder", "EPERM"],
  ]) {
    const source = new DesktopReadOnlySource({ ...fs, [method]: failAt(fs[method], root + target, code) });
    await assert.rejects(source.list(root, true, []), { code });
  }
  const deniedLink = new DesktopReadOnlySource({
    ...fs,
    lstat: async () => ({ isSymbolicLink: () => true }),
    stat: failAt(fs.stat, root + "/Regular.note", "EPERM"),
  });
  await assert.rejects(deniedLink.list(root, true, []), { code: "EPERM" });
});

test("inode fallback keeps separate directories when no usable identity is available", async (t) => {
  const root = await fixture(t);
  for (const name of ["A", "B"]) {
    await fs.mkdir(root + "/" + name);
    await fs.writeFile(root + "/" + name + "/one.note", notebook());
  }
  const source = new DesktopReadOnlySource({
    ...fs, realpath: undefined,
    stat: async path => Object.assign(await fs.stat(path), { ino: 0 }),
  });
  assert.deepEqual((await source.list(root, true, [])).map(entry => entry.path),
    [root + "/A/one.note", root + "/B/one.note"]);
});

test("ctime-only changes leave notebook and generic document revisions stable", async (t) => {
  const root = await fixture(t);
  const note = root + "/one.note", pdf = root + "/one.pdf";
  const bytes = notebook();
  await fs.writeFile(note, bytes);
  await fs.writeFile(pdf, bytes);
  let changeTime = 0;
  const change = stat => Object.assign(stat, { ctimeMs: ++changeTime });
  const touchingFs = {
    ...fs,
    stat: async path => change(await fs.stat(path)),
    open: async (path, flag) => {
      const handle = await fs.open(path, flag);
      return {
        stat: async () => change(await handle.stat()),
        read: (...args) => handle.read(...args),
        close: () => handle.close(),
      };
    },
  };
  const source = new DesktopReadOnlySource(touchingFs);
  const revision = await source.revision(note);
  const opened = await source.open(note);
  try {
    assert.equal(opened.descriptor.revision, revision);
    assert.ok((await opened.render(1)).length > 0);
  } finally {
    opened.close();
  }
  assert.equal(await source.revision(note), revision);
  const doc = await readDesktopDocument(touchingFs, pdf, bytes.length);
  assert.equal(doc.revision, await desktopDocumentRevision(touchingFs, pdf));
  assert.deepEqual(Buffer.from(doc.bytes), bytes);
});
