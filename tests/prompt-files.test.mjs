import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "prompt-files-"));
const output = join(directory, "prompt-files.mjs");
await build({ entryPoints: ["src/prompt-files.ts"], outfile: output, bundle: true, format: "esm", platform: "node" });
const { PromptFiles } = await import(`file://${output}`);
await rm(directory, { recursive: true, force: true });

function vault(initial = {}) {
  const files = new Map(Object.entries(initial));
  const io = {
    async list(root) {
      const prefix = root + "/", paths = [...files.keys()].filter(p => p.startsWith(prefix));
      const filesHere = paths.filter(p => !p.slice(prefix.length).includes("/"));
      const foldersHere = [...new Set(paths.map(p => p.slice(prefix.length).split("/")[0]).filter(x => paths.some(y => y.slice(prefix.length).startsWith(x + "/"))))].map(x => prefix + x);
      return { files: filesHere, folders: foldersHere };
    },
    async read(path) { return files.get(path) ?? null; },
    async exists(path) { return files.has(path); },
    async create(path, text) { if (files.has(path)) throw Error("exists"); files.set(path, text); },
    async write(path, text) { files.set(path, text); },
  };
  return { io, files };
}

test("creates canonical Markdown notes and resolves exact text snapshots", async () => {
  const { io, files } = vault();
  const library = new PromptFiles(io, { id: () => "prompt-1" });
  const text = "  Keep wording exactly.\n\nRetain paragraphs.  ";
  const created = await library.create({ name: "My recognition", kind: "recognition", text });
  assert.equal(created.text, text);
  assert.equal(created.path, "_supernote/Prompts/My recognition.md");
  assert.equal(created.id, "prompt-1");
  assert.match(files.get(created.path), /supernote_prompt: 1/);
  const resolved = await library.resolve({ path: created.path, id: created.id });
  assert.equal(resolved.hash, created.hash);
  files.set(created.path, files.get(created.path).replace("Keep wording exactly.", "Changed wording."));
  assert.notEqual((await library.resolve({ path: created.path })).hash, created.hash);
  await assert.rejects(library.create({ name: "My recognition", kind: "recognition", text }), /already exists/);
});

test("creates and resolves managed Digest prompts without altering their exact instruction text", async () => {
  const { io, files } = vault();
  const library = new PromptFiles(io, { id: () => "digest-prompt" });
  const text = "Summarize only supplied excerpts. Preserve uncertainty and source links.";
  const created = await library.create({ name: "Daily digest", kind: "digest", text });
  assert.equal(created.scope, "digest");
  assert.match(files.get(created.path), /kind: digest/);
  assert.equal((await library.resolve(created, "digest")).text, text);
  await assert.rejects(library.resolve(created, "recognition"), /different category/i);
});

test("keeps body bytes after injected YAML parsing and includes plain external Markdown", async () => {
  const body = " Preserve this  \r\n\r\n---not frontmatter---\r\n";
  const initial = { "_supernote/Prompts/managed.md": `---\r\nsupernote_prompt: 1\r\nkind: diagram\r\nlabels:\r\n  - one\r\n---\r\n${body}`, "Notes/plain.md": body };
  const { io } = vault(initial);
  const parseYaml = yaml => {
    assert.match(yaml, /labels:/);
    return { supernote_prompt: 1, kind: "diagram" };
  };
  const library = new PromptFiles(io, { parseYaml });
  const managed = await library.read("_supernote/Prompts/managed.md");
  assert.equal(managed.scope, "diagram");
  assert.equal(managed.text, body);
  const external = await library.read("Notes/plain.md", "cleanup");
  assert.equal(external.scope, "cleanup");
  assert.equal(external.text, body);
});

test("indexes managed Digest notes as a distinct prompt kind", async () => {
  const { io } = vault({ "_supernote/Prompts/Digest.md": "---\nsupernote_prompt: 1\nkind: digest\nid: daily-digest\n---\nUse only supplied excerpts." });
  const [note] = await new PromptFiles(io).list("digest");
  assert.equal(note.scope, "digest");
  assert.equal(note.id, "daily-digest");
});

test("migration preserves each revision and retries without replacing existing notes", async () => {
  const { io, files } = vault(); let counter = 0;
  const library = new PromptFiles(io, { id: () => `new-${++counter}` });
  const history = [
    { id: "legacy-prompt", name: "Faithful", scope: "recognition", text: "First exact text.", revision: 1 },
    { id: "legacy-prompt", name: "Faithful", scope: "recognition", text: "Second exact text.", revision: 2 },
  ];
  const first = await library.migrate(history);
  assert.equal(first["legacy-prompt@1"].path, "_supernote/Prompts/recognition/Faithful v1.md");
  assert.match(first["legacy-prompt@1"].id, /^legacy-[a-f0-9]{24}$/);
  assert.match(files.get(first["legacy-prompt@2"].path), /Second exact text\./);
  const contents = files.get(first["legacy-prompt@1"].path);
  const second = await library.migrate(history);
  assert.deepEqual(second, first);
  assert.equal(files.get(first["legacy-prompt@1"].path), contents);
});

test("migration separates same-name categories and preserves unrelated destination notes", async () => {
  const name = "Shared Name";
  const { io, files } = vault({ "_supernote/Prompts/recognition/Shared Name.md": "User-authored note; preserve." });
  const library = new PromptFiles(io);
  const result = await library.migrate([
    { id: "legacy-recognition", name, scope: "recognition", text: "Recognition." },
    { id: "legacy-cleanup", name, scope: "cleanup", text: "Cleanup." },
  ]);
  assert.equal(files.get("_supernote/Prompts/recognition/Shared Name.md"), "User-authored note; preserve.");
  assert.match(result["legacy-recognition@1"].path, /Shared Name \[[a-f0-9]{20}\]\.md$/);
  assert.equal(result["legacy-cleanup@1"].path, "_supernote/Prompts/cleanup/Shared Name.md");
  assert.equal((await library.read(result["legacy-cleanup@1"].path)).text, "Cleanup.");
});

test("scoped resolve rejects managed category mismatches and follows a unique ID after rename", async () => {
  const { io } = vault({
    "_supernote/Prompts/recognition.md": "---\nsupernote_prompt: 1\nkind: recognition\nid: stable-id\n---\nRecognize.",
    "_supernote/Prompts/archive/renamed.md": "---\nsupernote_prompt: 1\nkind: cleanup\nid: moved-id\n---\nClean.",
  });
  const library = new PromptFiles(io);
  await assert.rejects(library.resolve({ path: "_supernote/Prompts/recognition.md", id: "stable-id" }, "cleanup"), /different category/i);
  const moved = await library.resolve({ path: "_supernote/Prompts/archive/old.md", id: "moved-id" }, "cleanup");
  assert.equal(moved.path, "_supernote/Prompts/archive/renamed.md");
  assert.equal(moved.text, "Clean.");
});

test("ID-only resolution rejects duplicate IDs instead of picking an arbitrary note", async () => {
  const marker = id => `---\nsupernote_prompt: 1\nkind: recognition\nid: ${id}\n---\nPrompt.`;
  const { io } = vault({ "_supernote/Prompts/a.md": marker("duplicated"), "_supernote/Prompts/b.md": marker("duplicated") });
  await assert.rejects(new PromptFiles(io).resolve({ id: "duplicated" }), /more than one/i);
});

test("scan enforces per-prompt and total size limits and skips non-Markdown", async () => {
  const { io } = vault({ "_supernote/Prompts/large.md": "x".repeat(20_001), "_supernote/Prompts/readme.txt": "no" });
  const library = new PromptFiles(io);
  assert.deepEqual(await library.list(), []);
  await assert.rejects(library.read("_supernote/Prompts/large.md"), /20,000/);
  const bounded = new PromptFiles(io, { maxTotalChars: 1 });
  await assert.rejects(bounded.index(), /too large/);
});

test("ordinary Markdown metadata does not impose a prompt category or identity",async()=>{
  const {io}=vault({"Notes/Instructions.md":"---\nkind: cleanup\nid: business-note\n---\nExact user instructions."});
  const library=new PromptFiles(io);
  const chosen=await library.read("Notes/Instructions.md","recognition");
  assert.equal(chosen.scope,"recognition");assert.equal(chosen.id,undefined);
  assert.equal(chosen.text,"Exact user instructions.");
});

test("plain prompt notes accept empty frontmatter with either vault line ending",async()=>{
  for(const newline of ["\n","\r\n"]){
    const {io}=vault({"Notes/Prompt.md":`---${newline}---${newline} Exact text. ${newline}`});
    const chosen=await new PromptFiles(io).read("Notes/Prompt.md","cleanup");
    assert.equal(chosen.text,` Exact text. ${newline}`);assert.equal(chosen.scope,"cleanup");
  }
});

test("a malformed prompt is reported without hiding healthy notes or guessing a moved identity",async()=>{
  const {io}=vault({
    "_supernote/Prompts/Good.md":"---\nsupernote_prompt: 1\nkind: recognition\nid: good\n---\nGood instructions.",
    "_supernote/Prompts/Broken.md":"---\nkind: recognition\nNo closing frontmatter.",
  });
  const library=new PromptFiles(io),entries=await library.index();
  assert.deepEqual(entries.map(entry=>entry.name),["Good"]);
  assert.equal(library.issues[0].path,"_supernote/Prompts/Broken.md");
  assert.match(library.issues[0].message,/not closed/);
  assert.equal((await library.resolve({path:entries[0].path,id:"good"},"recognition")).text,"Good instructions.");
  await assert.rejects(library.resolve({path:"_supernote/Prompts/Moved.md",id:"good"},"recognition"),/invalid library notes/);
});

test("legacy migration follows an edited, renamed imported note instead of recreating its old filename",async()=>{
  const {io,files}=vault(),library=new PromptFiles(io);
  const legacy=[{id:"existing",revision:1,name:"Original",scope:"recognition",text:"Old instructions."}];
  const first=await library.migrate(legacy),ref=first["existing@1"],moved="_supernote/Prompts/Renamed.md";
  files.set(moved,files.get(ref.path).replace("Old instructions.","User edited these instructions."));files.delete(ref.path);
  const restored=await new PromptFiles(io).migrate(legacy);
  assert.equal(restored["existing@1"].path,moved);assert.equal(files.has(ref.path),false);
  assert.match(files.get(moved),/User edited these instructions/);
});
