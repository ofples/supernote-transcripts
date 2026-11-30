import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import test from "node:test";

const out = fileURLToPath(new URL("../test-artifacts/diagram-job-journal-test.cjs", import.meta.url));
await build({ entryPoints: ["src/diagram-job-journal.ts"], bundle: true, platform: "node", outfile: out });
const { SharedDiagramJobs, DiagramJobConflictError } = (await import(pathToFileURL(out).href)).default;
const hash = async text => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, "0")).join("");

function memoryIO(initial = new Map(), initialFolders = []) {
  const files = new Map(initial), folders = new Set(initialFolders);
  return { files, folders,
    exists: async path => files.has(path) || folders.has(path),
    read: async path => { if (!files.has(path)) throw Error("missing"); return files.get(path); },
    write: async (path, value) => files.set(path, value),
    create: async (path, value) => { if (files.has(path)) throw Error("exists"); files.set(path, value); },
    mkdir: async path => {
      if (folders.has(path) || files.has(path)) throw Error("already exists");
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (parent && !folders.has(parent)) throw Error("parent missing");
      folders.add(path);
    },
    list: async path => ({ files: [...files.keys()].filter(file => file.startsWith(`${path}/`) && !file.slice(path.length + 1).includes("/")), folders: [] }),
  };
}
const cacheKey = "a".repeat(64);
const promptText = "Preserve every label and connection.";
const prompt = { path: "_supernote/Prompts/Built-in diagram.md", text: promptText, hash: await hash(promptText) };
const job = (overrides = {}) => ({ id: cacheKey, status: "pending", cropPath: "Attachments/Diagram/crop.png", originalPath: "Attachments/Diagram/crop.png",
  cacheKey, promptHash: prompt.hash, model: "gpt-image-1", options: { endpoint: "https://api.openai.com/v1/images/edits" },
  updatedAt: 100, createdAt: "2026-11-20T00:00:00.000Z", prompt, ...overrides });

test("shared diagram journal saves immutable markdown records and projects only allowed job fields", async () => {
  const io = memoryIO(), journal = new SharedDiagramJobs(io, "Plugin/Shared", () => 1000);
  await journal.save(job({ issue: "private path C:/Users/name/note.note", apiKey: "must-not-be-shared" }));
  const loaded = await journal.load(cacheKey);
  assert.equal(loaded.status, "pending"); assert.equal(loaded.prompt.hash, prompt.hash);
  assert.equal("issue" in loaded, false); assert.equal("apiKey" in loaded, false);
  assert.equal(io.files.size, 1);
  const [path, body] = [...io.files.entries()][0];
  assert.match(path, /^Plugin\/Shared\/DiagramJobs\/[a-f0-9]{64}\/[a-f0-9]{64}\.md$/);
  assert.match(body, /^<!-- nomad-transcripts-diagram-job-v1 -->\n```json\n/);
  assert.doesNotMatch(body, /must-not-be-shared|private path|apiKey/);
});

test("journal creates a causal chain and rejects stale local state", async () => {
  const io = memoryIO(), first = new SharedDiagramJobs(io, "Shared"), stale = new SharedDiagramJobs(io, "Shared");
  await first.save(job()); await stale.load(cacheKey);
  const base = await first.load(cacheKey);
  const calling = { ...base, status: "calling", updatedAt: 200, attempts: [{ startedAt: "2026-11-20T00:00:01.000Z", status: "calling" }] };
  await first.save(calling);
  const staleResult = { ...base, status: "manual_retry", updatedAt: 300, attempts: [{ startedAt: "2026-11-20T00:00:01.000Z", status: "uncertain" }] };
  await assert.rejects(stale.save(staleResult), DiagramJobConflictError);
  const latest = await first.load(cacheKey);
  const done = { ...latest, status: "complete", updatedAt: 400, generatedPath: "Attachments/Diagram/generated.png",
    outputPath: "Attachments/Diagram/generated.png", generatedHash: "b".repeat(64),
    attempts: [{ startedAt: "2026-11-20T00:00:01.000Z", status: "complete" }] };
  await first.save(done);
  assert.equal((await first.load(cacheKey)).status, "complete");
  assert.equal(io.files.size, 3);
});

test("concurrent synced heads and damaged records require manual attention", async () => {
  const seed = memoryIO(), initial = new SharedDiagramJobs(seed, "Shared"); await initial.save(job());
  const leftIO = memoryIO(seed.files, seed.folders), rightIO = memoryIO(seed.files, seed.folders);
  const left = new SharedDiagramJobs(leftIO, "Shared"), right = new SharedDiagramJobs(rightIO, "Shared");
  const l = await left.load(cacheKey), r = await right.load(cacheKey);
  await left.save({ ...l, status: "calling", updatedAt: 200, attempts: [{ startedAt: "2026-11-20T00:00:01.000Z", status: "calling" }] });
  await right.save({ ...r, status: "manual_retry", updatedAt: 300, attempts: [{ startedAt: "2026-11-20T00:00:02.000Z", status: "uncertain" }] });
  for (const [path, body] of rightIO.files) leftIO.files.set(path, body);
  await assert.rejects(left.load(cacheKey), DiagramJobConflictError);

  const damagedIO = memoryIO(seed.files, seed.folders), damaged = new SharedDiagramJobs(damagedIO, "Shared");
  const [path, body] = [...damagedIO.files.entries()][0];
  damagedIO.files.set(path, body.replace('"status":"pending"', '"status":"complete"'));
  await assert.rejects(damaged.load(cacheKey), /damaged|concurrent/);
});

test("journal rejects keys, source-like paths, credential endpoints, and incorrect prompts", async () => {
  const io = memoryIO(), journal = new SharedDiagramJobs(io, "Shared");
  await assert.rejects(journal.load("../private"), /cache identity/);
  await assert.rejects(journal.save(job({ options: { endpoint: "https://user:password@example.com/v1" } })), /Invalid shared/);
  await assert.rejects(journal.save(job({ prompt: { ...prompt, hash: "c".repeat(64) } })), /Invalid shared/);
  assert.equal(io.files.size, 0);
});
