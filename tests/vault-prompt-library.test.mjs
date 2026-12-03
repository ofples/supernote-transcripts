import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const directory = fileURLToPath(new URL("../", import.meta.url));
await build({ entryPoints: [`${directory}src/vault-prompt-library.ts`], outfile: `${directory}test-artifacts/vault-prompt-library-test.mjs`, bundle: true, format: "esm", platform: "browser",
  plugins: [{ name: "mock-obsidian", setup(build) { build.onResolve({ filter: /^obsidian$/ }, () => ({ path: `${directory}tests/mock-obsidian.mjs` })); } }] });
const { VaultPromptLibrary } = await import("../test-artifacts/vault-prompt-library-test.mjs");

function fixture({ failSave = false } = {}) {
  const files = new Map(), folders = new Set(["_supernote"]), opened = [];
  const adapter = {
    exists: async path => files.has(path) || folders.has(path),
    read: async path => { if (!files.has(path)) throw Error("missing"); return files.get(path); },
    write: async (path, text) => files.set(path, text),
    create: async (path, text) => { if (files.has(path)) throw Error("already exists"); files.set(path, text); },
    list: async path => {
      const prefix = path ? path + "/" : "", children = new Set(), filePaths = [];
      for (const file of files.keys()) if (file.startsWith(prefix)) {
        const remainder = file.slice(prefix.length), first = remainder.split("/")[0];
        if (remainder.includes("/")) children.add(prefix + first); else filePaths.push(file);
      }
      for (const folder of folders) if (folder.startsWith(prefix) && folder !== path) {
        const remainder = folder.slice(prefix.length), first = remainder.split("/")[0];
        if (remainder && !remainder.includes("/")) children.add(folder);
        else if (remainder.includes("/")) children.add(prefix + first);
      }
      return { files: filePaths, folders: [...children] };
    },
  };
  const vault = {
    adapter,
    createFolder: async path => { folders.add(path); },
    create: async (path, text) => { if (files.has(path)) throw Error("already exists"); files.set(path, text); },
    getAbstractFileByPath: path => files.has(path) || folders.has(path) || [...files.keys()].some(key => key.startsWith(path + "/")) ? { path } : null,
    getMarkdownFiles: () => [...files.keys()].filter(path => path.endsWith(".md")).map(path => ({ path, basename: path.split("/").at(-1).replace(/\.md$/i, "") })),
  };
  const app = { vault, workspace: { openLinkText: async path => opened.push(path) } };
  app.fileManager = { renameFile: async (file, destination) => {
    const from = file.path;
    if (files.has(destination) || folders.has(destination)) throw Error("destination exists");
    const movedFiles = [...files].filter(([path]) => path === from || path.startsWith(from + "/"));
    const movedFolders = [...folders].filter(path => path === from || path.startsWith(from + "/"));
    if (!movedFiles.length && !movedFolders.length) throw Error("source missing");
    for (const [path] of movedFiles) files.delete(path);
    for (const path of movedFolders) folders.delete(path);
    for (const [path, value] of movedFiles) files.set(destination + path.slice(from.length), value);
    for (const path of movedFolders) folders.add(destination + path.slice(from.length));
  } };
  const config = { promptFolder: "_supernote/Prompts", profiles: [], rules: [
    { id: "source", promptFiles: { cleanup: { path: "_supernote/Prompts/Source.md" } },
      extensions: { "page-tool": { enabled: true, promptFile: { path: "_supernote/Prompts/Source extension.md", id: "source-extension" } } } },
  ], promptFiles: { recognition: { path: "_supernote/Prompts/Global.md" } },
    extensions: { "global-tool": { settings: { mode: "careful" }, promptFile: { path: "_supernote/Prompts/Global extension.md", id: "global-extension" } } } };
  const save = async () => { if (failSave) throw Error("settings save failed"); };
  const parseYaml = yaml => {
    const result = {};
    for (const line of yaml.split(/\r?\n/)) {
      const match = /^([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(line);
      if (match) result[match[1]] = /^\d+$/.test(match[2]) ? Number(match[2]) : match[2];
    }
    return result;
  };
  const library = new VaultPromptLibrary(app, () => config, "_supernote/Prompts", save, parseYaml);
  return { app, files, folders, opened, config, library };
}

test("repeat create chooses a new Markdown filename and preserves frontmatter scope", async () => {
  const f = fixture();
  const first = await f.library.create("recognition", "Field notes");
  const second = await f.library.create("recognition", "Field notes");
  assert.equal(first.path, "_supernote/Prompts/Field notes.md");
  assert.equal(second.path, "_supernote/Prompts/Field notes 2.md");
  const firstText = await f.library.resolve(first, "recognition");
  assert.match(firstText.text, /Preserve the writer/);
  assert.equal(firstText.scope, "recognition");
  assert.match(f.files.get(first.path), /supernote_prompt: 1\nkind: recognition/);
  f.files.set("_supernote/Prompts/New cleanup prompt.md","");
  const cleanup=await f.library.create("cleanup");
  assert.equal(cleanup.path,"_supernote/Prompts/New cleanup prompt 2.md");
  assert.equal(f.files.get("_supernote/Prompts/New cleanup prompt.md"),"");
});

test("Digest prompt creation uses a faithful, source-grounded default and remaps its global binding", async () => {
  const f = fixture();
  const created = await f.library.create("digest");
  assert.equal(created.path, "_supernote/Prompts/New digest prompt.md");
  const saved = await f.library.resolve(created, "digest");
  assert.equal(saved.scope, "digest");
  assert.match(saved.text, /supplied transcript excerpts/);
  assert.match(saved.text, /Do not add facts/);
  assert.match(saved.text, /source link supplied by the app/);
  await f.library.choose("digest", created.path);
  assert.equal(f.config.promptFiles.digest.path, created.path);
  f.config.digestWorkflow = { promptFile: { ...created } };
  f.config.sharedPreferencesBaseline = { promptFiles: { digest: { ...created } } };
  const baselineBeforeMove = structuredClone(f.config.sharedPreferencesBaseline);
  await assert.rejects(f.library.choose("digest", created.path, "source"), /global/i);
  await f.library.moveLibrary("_supernote/Prompt Library");
  assert.equal(f.config.promptFiles.digest.path, "_supernote/Prompt Library/New digest prompt.md");
  assert.equal(f.config.digestWorkflow.promptFile.path, "_supernote/Prompt Library/New digest prompt.md");
  assert.equal(f.config.digestWorkflow.promptFile.id, created.id);
  assert.deepEqual(f.config.sharedPreferencesBaseline, baselineBeforeMove, "the previously agreed baseline stays unchanged when a mutable reference moves");
  assert.match(f.files.get(f.config.promptFiles.digest.path), /kind: digest/);
});

test("Digest prompt availability does not create or alter the three existing prompt defaults", async () => {
  const f = fixture();
  f.config.promptFiles = {
    recognition: { path: "_supernote/Prompts/Recognition.md", id: "recognition-id" },
    cleanup: { path: "_supernote/Prompts/Cleanup.md", id: "cleanup-id" },
    diagram: { path: "_supernote/Prompts/Diagram.md", id: "diagram-id" },
  };
  const before = structuredClone(f.config.promptFiles);
  await f.library.getSnapshot();
  assert.deepEqual(f.config.promptFiles, before);
  assert.equal(f.config.promptFiles.digest, undefined);
  await f.library.create("digest");
  assert.deepEqual({ ...f.config.promptFiles, digest: undefined }, { ...before, digest: undefined });
});

test("plain Markdown notes can be selected with a caller scope; marked notes enforce their scope", async () => {
  const f = fixture();
  f.files.set("Reference notes/cleanup.md", "Fix punctuation only.\nKeep all quotations.");
  await f.app.vault.createFolder("Reference notes");
  const plain = await f.library.resolve({ path: "Reference notes/cleanup.md" }, "cleanup");
  assert.equal(plain.text, "Fix punctuation only.\nKeep all quotations.");
  f.files.set("Reference notes/recognition.md", "---\nsupernote_prompt: 1\nkind: recognition\n---\nTranscribe exactly.");
  await assert.rejects(f.library.resolve({ path: "Reference notes/recognition.md" }, "cleanup"), /different category/i);
});

test("move relocates the library and mutable global/source bindings while preserving note bodies", async () => {
  const f = fixture();
  f.files.set("_supernote/Prompts/Global.md", "---\nsupernote_prompt: 1\nkind: recognition\nid: global\n---\nGlobal instructions.");
  f.files.set("_supernote/Prompts/Source.md", "---\nsupernote_prompt: 1\nkind: cleanup\nid: source\n---\nSource instructions.");
  f.folders.add("_supernote/Prompts");
  await f.library.moveLibrary("_supernote/Prompt Library");
  assert.equal(f.library.folder, "_supernote/Prompt Library");
  assert.equal(f.config.promptFolder, "_supernote/Prompt Library");
  assert.equal(f.config.promptFiles.recognition.path, "_supernote/Prompt Library/Global.md");
  assert.equal(f.config.rules[0].promptFiles.cleanup.path, "_supernote/Prompt Library/Source.md");
  assert.equal(f.config.extensions["global-tool"].promptFile.path,"_supernote/Prompt Library/Global extension.md");
  assert.equal(f.config.extensions["global-tool"].promptFile.id,"global-extension");
  assert.equal(f.config.rules[0].extensions["page-tool"].promptFile.path,"_supernote/Prompt Library/Source extension.md");
  assert.match(f.files.get("_supernote/Prompt Library/Global.md"), /Global instructions\./);
  assert.equal(f.files.has("_supernote/Prompts/Global.md"), false);
});

test("failed settings save rolls back folder move and all mutable references", async () => {
  const f = fixture({ failSave: true });
  f.files.set("_supernote/Prompts/Global.md", "---\nsupernote_prompt: 1\nkind: recognition\n---\nKeep me.");
  f.folders.add("_supernote/Prompts");
  f.config.digestWorkflow = { promptFile: { path: "_supernote/Prompts/Global.md", id: "global" } };
  f.config.extensions={"global-tool":{promptFile:{path:"_supernote/Prompts/Extension.md",id:"extension"}}};
  f.config.rules[0].extensions={"source-tool":{promptFile:{path:"_supernote/Prompts/Source extension.md",id:"source-extension"}}};
  f.config.sharedPreferencesBaseline = { promptFiles: { digest: { path: "_supernote/Prompts/Global.md", id: "global" } } };
  const before = structuredClone(f.config);
  await assert.rejects(f.library.moveLibrary("_supernote/Prompt Library"), /settings save failed/);
  assert.equal(f.library.folder, "_supernote/Prompts");
  assert.deepEqual(f.config, before);
  assert.equal(f.files.get("_supernote/Prompts/Global.md").includes("Keep me."), true);
  assert.equal(f.files.has("_supernote/Prompt Library/Global.md"), false);
});

test("a failed first library move does not commit migration defaults or strand references",async()=>{
  const f=fixture({failSave:true});
  delete f.config.promptFiles;f.config.rules=[];
  f.config.promptLibrary=[{id:"legacy",revision:1,name:"Existing",scope:"recognition",text:"Keep the exact original."}];
  f.config.promptDefaults={recognition:{ref:{id:"legacy",revision:1}}};
  f.config.promptFolder="Notes/Prompts"; // The settings form has staged this destination.
  await assert.rejects(f.library.moveLibrary("Notes/Prompts"),/settings save failed/);
  assert.equal(f.config.promptFolder,"_supernote/Prompts");assert.equal(f.config.promptFiles,undefined);
  assert.equal(f.library.folder,"_supernote/Prompts");
  assert.ok([...f.files].some(([path,text])=>path.startsWith("_supernote/Prompts/")&&text.includes("Keep the exact original.")));
});

test("an empty folder created by the picker accepts the library without deleting unrelated contents",async()=>{
  const f=fixture();f.folders.add("_supernote/Prompts");f.folders.add("Selected");f.folders.add("Selected/Prompts");
  f.files.set("_supernote/Prompts/Global.md","Recognition prompt text.");
  await f.library.moveLibrary("Selected/Prompts");
  assert.equal(f.files.get("Selected/Prompts/Global.md"),"Recognition prompt text.");
  assert.equal(f.config.promptFiles.recognition.path,"Selected/Prompts/Global.md");
  f.folders.add("Occupied");f.files.set("Occupied/Personal.md","Personal note.");
  await assert.rejects(f.library.moveLibrary("Occupied"),/new or empty/);
  assert.equal(f.files.get("Occupied/Personal.md"),"Personal note.");
  assert.equal(f.library.folder,"Selected/Prompts");
});
