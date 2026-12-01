import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const directory = fileURLToPath(new URL("../", import.meta.url));
await mkdir(`${directory}test-artifacts`, { recursive: true });
await Promise.all([
  build({ entryPoints: [`${directory}src/catalog.ts`], outfile: `${directory}test-artifacts/prompt-catalog.mjs`, bundle: true, format: "esm", platform: "browser" }),
  build({ entryPoints: [`${directory}src/mirror-sync.ts`], outfile: `${directory}test-artifacts/prompt-mirror-sync.mjs`, bundle: true, format: "esm", platform: "browser" }),
  build({ entryPoints: [`${directory}src/support-storage.ts`], outfile: `${directory}test-artifacts/prompt-support-storage.mjs`, bundle: true, format: "esm", platform: "browser" }),
]);
const { MirrorCatalog } = await import("../test-artifacts/prompt-catalog.mjs");
const { reconcileMirror, portableMirrorEqual } = await import("../test-artifacts/prompt-mirror-sync.mjs");
const { remapSupportReferences } = await import("../test-artifacts/prompt-support-storage.mjs");
const { portablePreferences, reconcilePreferences, SharedPreferencesStore } = await import("../src/shared-preferences.mjs");

const bindings = (path = "_supernote/Prompts/Recognize.md") => ({ recognition: { path, id: "stable-prompt" } });
const diagrams = () => ({ mode: "generate", preferGenerated: true, prompt: { path: "_supernote/Prompts/Diagram.md", id: "diagram-prompt" } });
const portableMirror = () => ({
  profile: { id: "local", name: "Local", model: "model", endpoint: "https://example.test/v1", prompt: "Transcribe", glossaries: [] },
  output: "Transcripts", recursive: true, exclude: [],
});
const prefs = () => ({
  profile: { model: "model", endpoint: "https://example.test/v1", prompt: "Transcribe", glossaries: [] },
  showPageHeadings: true,
});
function catalogFixture() {
  const files = new Map(), folders = new Set();
  const io = {
    exists: async path => files.has(path) || folders.has(path),
    read: async path => files.get(path),
    write: async (path, value) => files.set(path, value),
    create: async (path, value) => { if (files.has(path)) throw Error("exists"); files.set(path, value); },
    mkdir: async path => folders.add(path),
    list: async path => ({ files: [...files.keys()].filter(p => p.startsWith(path + "/")), folders: [] }),
  };
  return { files, io, catalog: new MirrorCatalog(io) };
}
function prefsFixture() {
  const files = new Map(), folders = new Set();
  return { files, io: {
    exists: async path => files.has(path) || folders.has(path), read: async path => files.get(path),
    write: async (path, value) => files.set(path, value), create: async (path, value) => files.set(path, value),
    mkdir: async path => folders.add(path), list: async path => ({ files: [...files.keys()].filter(p => p.startsWith(path + "/")), folders: [] }),
  } };
}

test("portable mirror sync carries strict source prompt and diagram bindings; absent fields keep legacy shape", async () => {
  const f = catalogFixture();
  await f.catalog.save("source-1", "Source", portableMirror());
  const legacy = await f.catalog.load("source-1");
  assert.equal(Object.hasOwn(legacy, "promptFiles"), false);
  assert.equal(Object.hasOwn(legacy, "diagrams"), false);

  const configured = { ...portableMirror(), promptFiles: bindings(), diagrams: diagrams() };
  await f.catalog.save("source-1", "Source", configured);
  const loaded = await f.catalog.load("source-1");
  assert.deepEqual(loaded.promptFiles, configured.promptFiles);
  assert.deepEqual(loaded.diagrams, configured.diagrams);
  await assert.rejects(f.catalog.save("source-2", "Bad", { ...portableMirror(), promptFiles: { recognition: { path: "../private.md" } } }), /prompt file bindings/i);
  await assert.rejects(f.catalog.save("source-3", "Bad", { ...portableMirror(), diagrams: { mode: "generate", prompt: { path: "C:/secret.md" } } }), /diagram settings/i);
});

test("shared global settings accept a Markdown Digest prompt while per-source bindings stay scoped", async () => {
  const ref = { path: "_supernote/Prompts/Daily digest.md", id: "daily-digest" };
  const f = catalogFixture();
  await assert.rejects(f.catalog.save("source-digest", "Digest", { ...portableMirror(), promptFiles: { digest: ref } }), /prompt file bindings/i);

  const local = { ...prefs(), promptFiles: { digest: ref } };
  assert.deepEqual(portablePreferences(local).promptFiles, { digest: ref });
  assert.throws(() => portablePreferences({ ...prefs(), promptFiles: { digest: { path: "../private.md" } } }), /prompt file bindings/i);
});

test("optional prompt bindings and diagrams participate in three-way source reconciliation", () => {
  const base = portableMirror(), local = portableMirror(), remote = portableMirror();
  base.promptFiles = bindings(); local.promptFiles = bindings("_supernote/Prompts/Local.md");
  remote.promptFiles = structuredClone(base.promptFiles);
  remote.diagrams = diagrams();
  const merged = reconcileMirror(local, base, remote);
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.value.promptFiles, local.promptFiles);
  assert.deepEqual(merged.value.diagrams, remote.diagrams);
  assert.equal(merged.publish, true);

  local.diagrams = { mode: "extract" };
  const conflictBase = { ...base, diagrams: diagrams() }, conflictLocal = { ...local, diagrams: { mode: "off" } }, conflictRemote = { ...remote, diagrams: { mode: "extract" } };
  assert.deepEqual(reconcileMirror(conflictLocal, conflictBase, conflictRemote).conflicts, ["diagrams"]);
  assert.equal(portableMirrorEqual(portableMirror(), { ...portableMirror(), promptFiles: undefined }), true);
});

test("global preferences sync bindings and diagram defaults without changing legacy shape or secrets", async () => {
  const old = prefs();
  assert.deepEqual(Object.keys(portablePreferences(old)).sort(), ["profile", "showPageHeadings"]);
  const local = { ...prefs(), promptFiles: bindings(), diagrams: diagrams(), diagramImageApiKey: "private-key" };
  const portable = portablePreferences(local);
  assert.deepEqual(portable.promptFiles, local.promptFiles);
  assert.deepEqual(portable.diagrams, local.diagrams);
  assert.equal(JSON.stringify(portable).includes("private-key"), false);
  assert.throws(() => portablePreferences({ ...prefs(), promptFiles: { recognition: { path: "../bad.md" } } }), /prompt file bindings/i);
  assert.throws(() => portablePreferences({ ...prefs(), diagrams: { mode: "off", prompt: { path: "/absolute.md" } } }), /diagram settings/i);

  const remote = { ...prefs(), promptFiles: bindings(), diagrams: diagrams() };
  const { io } = prefsFixture();
  const stored = new SharedPreferencesStore(io, "_supernote/Shared Data");
  const revision = await stored.save(remote, null);
  assert.deepEqual((await stored.load()).preferences, portablePreferences(remote));
  const nextLocal = { ...remote, promptFiles: bindings("_supernote/Prompts/Local.md") };
  const nextRemote = { ...remote, diagrams: { mode: "extract" } };
  const merged = reconcilePreferences(nextLocal, remote, nextRemote);
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.value.promptFiles, nextLocal.promptFiles);
  assert.deepEqual(merged.value.diagrams, nextRemote.diagrams);
  assert.ok(revision.revision);
});

test("support relocation remaps mutable prompt folder and refs but leaves causal snapshots untouched", () => {
  const from = "_supernote/Support", to = "_supernote/New Support";
  const originalBaseline = { ...portableMirror(), promptFiles: bindings(`${from}/Prompts/Old.md`), diagrams: { mode: "generate", prompt: { path: `${from}/Prompts/Diagram.md`, id: "diag" } } };
  const config = {
    promptFolder: `${from}/Prompts`, promptFiles: bindings(`${from}/Prompts/Global.md`),
    diagrams: { mode: "generate", prompt: { path: `${from}/Prompts/Default.md`, id: "default" } },
    sharedPreferencesBaseline: { ...prefs(), promptFiles: bindings(`${from}/Prompts/Global.md`) },
    profiles: [], rules: [{ promptFiles: bindings(`${from}/Prompts/Source.md`), diagrams: { mode: "generate", prompt: { path: `${from}/Prompts/SourceDiagram.md`, id: "source-diagram" } }, sharedBaseline: structuredClone(originalBaseline) }],
  };
  const store = { history: [], notebooks: {} };
  remapSupportReferences(config, store, from, to);
  assert.equal(config.promptFolder, `${to}/Prompts`);
  assert.equal(config.promptFiles.recognition.path, `${to}/Prompts/Global.md`);
  assert.equal(config.diagrams.prompt.path, `${to}/Prompts/Default.md`);
  assert.equal(config.sharedPreferencesPending, true);
  assert.equal(config.rules[0].promptFiles.recognition.path, `${to}/Prompts/Source.md`);
  assert.equal(config.rules[0].diagrams.prompt.path, `${to}/Prompts/SourceDiagram.md`);
  assert.deepEqual(config.rules[0].sharedBaseline, originalBaseline);
  assert.equal(config.rules[0].sharedPending, true);
});
