import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { createCanvas } from "@napi-rs/canvas";
import test from "node:test";

const out = fileURLToPath(new URL("../test-artifacts/diagram-workflow-test.cjs", import.meta.url));
await build({ entryPoints: ["src/diagram-workflow.ts"], bundle: true, platform: "node", outfile: out });
const { createDiagramWorkflow, DiagramWorkflowError } = (await import(pathToFileURL(out).href)).default;
const png = color => { const canvas = createCanvas(3, 2); if (color) { const ctx = canvas.getContext("2d"); ctx.fillStyle = color; ctx.fillRect(0, 0, 3, 2); } return new Uint8Array(canvas.toBuffer("image/png")); };
const dataUrl = bytes => `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
const hash = async text => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, "0")).join("");

function hostFixture(overrides = {}) {
  const files = new Map(), events = [], store = { diagramJobs: {} };
  const host = {
    store,
    now: () => Date.parse("2026-11-20T12:00:00.000Z"),
    readAttachment: async path => files.get(path),
    writeAttachment: async (path, bytes) => { events.push(`write:${path}`); files.set(path, new Uint8Array(bytes)); },
    saveState: async () => { events.push("save"); },
    crop: async (_data, bounds) => { events.push(`crop:${bounds.join(",")}`); return dataUrl(png()); },
    provider: { generate: async () => { events.push("provider"); return { bytes: png(), mime: "image/png" }; } },
    ...overrides,
  };
  return { host, files, events, store };
}

test("extract saves originals before placeholder replacement and produces stable relative embeds", async () => {
  const fixture = hostFixture(); const workflow = createDiagramWorkflow(fixture.host);
  const result = await workflow.extract({ pageId: "page-1", fingerprint: "rev1", sourceId: "source/path", regions: [
    { id: "fig_1", bounds: [0.2, 0.3, 0.4, 0.5] },
  ], renderedDataUrl: "rendered", outputPath: "Transcripts/Note.md", attachmentsFolder: "Attachments/Diagrams", text: "Before {{diagram:fig_1}} after." });
  assert.equal(result.diagrams.length, 1);
  assert.match(result.diagrams[0].originalPath, /^Attachments\/Diagrams\/diagram-[a-f0-9]{24}\.png$/);
  assert.equal(fixture.events[0], "crop:0.2,0.3,0.4,0.5");
  assert.match(result.text, /!\[Diagram\]\(\.\.\/Attachments\/Diagrams\/diagram-/);
  assert.doesNotMatch(result.text, /\{\{diagram:/);
  assert.equal(fixture.files.size, 1);
});

test("extract rejects missing, duplicate, unknown, and unsafe region tokens before saving anything", async () => {
  const fixture = hostFixture(); const workflow = createDiagramWorkflow(fixture.host);
  const base = { pageId: "p", fingerprint: "f", sourceId: "s", regions: [{ id: "x", bounds: [0, 0, 1, 1] }], renderedDataUrl: "image", outputPath: "out.md", attachmentsFolder: "Att", text: "no token" };
  for (const text of ["no token", "{{diagram:x}} {{diagram:x}}", "{{diagram:other}}"])
    await assert.rejects(workflow.extract({ ...base, text }), DiagramWorkflowError);
  assert.equal(fixture.files.size, 0);
  await assert.rejects(workflow.extract({ ...base, regions: Array.from({ length: 21 }, (_, i) => ({ id: `x${i}`, bounds: [0, 0, 1, 1] })) }), /at most 20/);
});

test("generation persists calling intent before provider, attachment before completion, and preserves source crop", async () => {
  const fixture = hostFixture(); const workflow = createDiagramWorkflow(fixture.host);
  const record = { id: "fig", pageId: "p", fingerprint: "rev", bounds: [0, 0, 1, 1], originalPath: "Att/original.png", selected: "original" };
  fixture.files.set(record.originalPath, png());
  fixture.host.provider.generate = async () => { assert.equal(fixture.events.at(-1), "save"); fixture.events.push("provider"); return { bytes: png(), mime: "image/png" }; };
  const prompt = { path: "_supernote/Prompts/Built-in diagram.md", text: "Simplify and preserve semantics", hash: await hash("Simplify and preserve semantics") };
  const result = await workflow.generate(record, { promptSnapshot: prompt, settings: { endpoint: "https://api.example/v1", model: "image-model", dailyLimit: 2 }, preferGenerated: true });
  assert.equal(result.selected, "generated"); assert.match(result.generatedPath, /^Att\/original-diagram-[a-f0-9]{16}-01\.png$/);
  assert.ok(fixture.files.has(record.originalPath));
  assert.deepEqual(fixture.events.map(e => e === "provider" ? e : e.startsWith("write:") ? "write" : e), ["save", "provider", "save", "write", "save"]);
  const job = fixture.store.diagramJobs[result.jobId];
  assert.equal(job.status, "complete"); assert.equal(job.options.endpoint, "https://api.example/v1");
  assert.equal(job.attempts[0].status, "complete");
});

test("verified cache bypasses daily limit and missing provider never writes a paid-call intent", async () => {
  const fixture = hostFixture(); const workflow = createDiagramWorkflow(fixture.host);
  const record = { id: "fig", pageId: "p", fingerprint: "rev", bounds: [0, 0, 1, 1], originalPath: "Att/original.png", selected: "original" };
  fixture.files.set(record.originalPath, png());
  const prompt = { path: "prompt.md", text: "Preserve meaning", hash: await hash("Preserve meaning") };
  const first = await workflow.generate(record, { promptSnapshot: prompt, settings: { endpoint: "https://api.example/v1", model: "image-model", dailyLimit: 1 } });
  const limited = await workflow.generate(record, { promptSnapshot: prompt, settings: { endpoint: "https://api.example/v1", model: "different-model", dailyLimit: 1 } });
  assert.match(limited.issue, /Daily image generation limit/);
  assert.equal(limited.generationPending,true);
  const resumed = await workflow.generate(limited,{promptSnapshot:prompt,settings:{endpoint:"https://api.example/v1",model:"different-model",dailyLimit:3}});
  assert.ok(resumed.generatedPath);assert.equal(resumed.issue,undefined);assert.equal(resumed.generationPending,undefined);
  const cached = await workflow.generate(record, { promptSnapshot: prompt, settings: { endpoint: "https://api.example/v1", model: "image-model", dailyLimit: 1 }, preferGenerated: true });
  assert.equal(cached.generatedPath, first.generatedPath); assert.equal(cached.selected, "generated");
  fixture.host.provider = undefined;
  const cachedWithoutKey = await workflow.generate(cached, { promptSnapshot: prompt, settings: { endpoint: "https://api.example/v1", model: "image-model", dailyLimit: 1 }, preferGenerated: true });
  assert.equal(cachedWithoutKey.selected, "generated"); assert.equal(cachedWithoutKey.issue, undefined);

  const noKey = hostFixture({ provider: undefined }); const noKeyWorkflow = createDiagramWorkflow(noKey.host);
  noKey.files.set(record.originalPath, png());
  const issue = await noKeyWorkflow.generate(record, { promptSnapshot: prompt, settings: { endpoint: "https://api.example/v1", model: "image-model", dailyLimit: 5 } });
  assert.match(issue.issue, /API key/); assert.deepEqual(noKey.events, []); assert.deepEqual(noKey.store.diagramJobs, {});
  assert.equal(issue.generationPending,true);
  noKey.host.provider={generate:async()=>({bytes:png(),mime:"image/png"})};
  const connected=await noKeyWorkflow.generate(issue,{promptSnapshot:prompt,settings:{endpoint:"https://api.example/v1",model:"image-model",dailyLimit:5}});
  assert.ok(connected.generatedPath);assert.equal(connected.issue,undefined);
});

test("generated cache reuse requires matching durable byte hash and explicit retry after corruption", async () => {
  let calls = 0;
  const fixture = hostFixture(); const workflow = createDiagramWorkflow({ ...fixture.host,
    provider: { generate: async () => { calls++; return { bytes: png(calls === 1 ? "red" : "blue"), mime: "image/png" }; } },
  });
  const record = { id: "fig", pageId: "p", fingerprint: "rev", bounds: [0, 0, 1, 1], originalPath: "Att/original.png", selected: "original" };
  fixture.files.set(record.originalPath, png());
  const prompt = { path: "prompt.md", text: "Preserve meaning", hash: await hash("Preserve meaning") };
  const settings = { endpoint: "https://api.example/v1", model: "image-model", dailyLimit: 3 };
  const first = await workflow.generate(record, { promptSnapshot: prompt, settings });
  fixture.files.set(first.generatedPath, png("green")); // still a valid PNG, but not the bytes recorded by the job
  const blocked = await workflow.generate(first, { promptSnapshot: prompt, settings, preferGenerated: true });
  assert.equal(calls, 1); assert.equal(blocked.selected, "original"); assert.match(blocked.issue, /already have been billed/);
  const retried = await workflow.generate(first, { promptSnapshot: prompt, settings, explicitRetry: true, preferGenerated: true });
  assert.equal(calls, 2); assert.equal(retried.selected, "generated"); assert.notEqual(retried.generatedPath, first.generatedPath);
  assert.equal(fixture.store.diagramJobs[first.jobId].attempts.length, 2);
});

test("recrop writes a new collision-safe local crop and clears generated selection without provider calls", async () => {
  const fixture = hostFixture(); const workflow = createDiagramWorkflow(fixture.host);
  const record = { id: "fig", pageId: "p", fingerprint: "rev", bounds: [0, 0, 0.5, 0.5], originalPath: "Att/original.png", generatedPath: "Att/generated.png", selected: "generated", jobId: "a".repeat(64) };
  const updated = await workflow.recrop(record, { renderedDataUrl: "rendered", bounds: [0.2, 0.1, 0.6, 0.7] });
  assert.notEqual(updated.originalPath, record.originalPath); assert.equal(updated.selected, "original");
  assert.equal(updated.generatedPath, undefined); assert.equal(updated.jobId, undefined); assert.equal(updated.bounds[0], 0.2);
  assert.equal(fixture.events.includes("provider"), false);
});
