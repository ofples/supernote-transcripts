import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import test from "node:test";

const out = fileURLToPath(new URL("../test-artifacts/diagrams-test.cjs", import.meta.url));
await build({ entryPoints: ["src/diagrams.ts"], bundle: true, platform: "node", outfile: out });
const { validateDiagramRegions, diagramCacheKey, cropDiagram, runDiagramGeneration, isDiagramJob } = (await import(pathToFileURL(out).href)).default;

test("diagram regions validate normalized coordinates and unique model-safe IDs", () => {
  assert.deepEqual(validateDiagramRegions([{ id: "diag_1", bounds: [0.1, 0.2, 0.3, 0.4], anchor: "as shown" }]), [
    { id: "diag_1", bounds: [0.1, 0.2, 0.3, 0.4], anchor: "as shown" },
  ]);
  assert.throws(() => validateDiagramRegions([{ id: "../oops", bounds: [0, 0, 1, 1] }]), /invalid or duplicate/);
  assert.throws(() => validateDiagramRegions([{ id: "x", bounds: [0.8, 0, 0.3, 1] }]), /outside/);
  assert.throws(() => validateDiagramRegions([{ id: "x", bounds: [0, 0, 1, 1] }, { id: "x", bounds: [0, 0, 1, 1] }]), /duplicate/);
});

test("cache key changes with crop, prompt, model, or options and sorts object keys", async () => {
  const a = await diagramCacheKey("crop", "prompt", "model", { size: "small", quality: "high" });
  const b = await diagramCacheKey("crop", "prompt", "model", { quality: "high", size: "small" });
  assert.equal(a.key, b.key);
  assert.notEqual(a.key, (await diagramCacheKey("other", "prompt", "model")).key);
  assert.notEqual(a.key, (await diagramCacheKey("crop", "changed", "model")).key);
  assert.notEqual(a.key, (await diagramCacheKey("crop", "prompt", "other")).key);
});

test("cropDiagram uses normalized page bounds, clamps padding, and emits a PNG", async () => {
  const canvas = createCanvas(100, 80); const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white"; ctx.fillRect(0, 0, 100, 80); ctx.fillStyle = "red"; ctx.fillRect(30, 20, 20, 20);
  const oldDoc = globalThis.document, oldBitmap = globalThis.createImageBitmap;
  globalThis.document = { createElement: () => createCanvas(1, 1) };
  globalThis.createImageBitmap = async blob => { const img = await loadImage(Buffer.from(await blob.arrayBuffer())); img.close = () => {}; return img; };
  try {
    const data = await cropDiagram(canvas.toDataURL(), [0.3, 0.25, 0.2, 0.25], { padding: 0, maxEdge: 100 });
    assert.match(data, /^data:image\/png;base64,/);
    const croppedImage = await loadImage(Buffer.from(data.split(",")[1], "base64"));
    const croppedCanvas = createCanvas(croppedImage.width, croppedImage.height);
    croppedCanvas.getContext("2d").drawImage(croppedImage, 0, 0);
    assert.equal(croppedImage.width, 20); assert.equal(croppedImage.height, 20);
    assert.deepEqual([...croppedCanvas.getContext("2d").getImageData(10, 10, 1, 1).data].slice(0, 3), [255, 0, 0]);
    await assert.rejects(cropDiagram(data, [0.9, 0, 0.2, 1]), /inside/);
  } finally { globalThis.document = oldDoc; globalThis.createImageBitmap = oldBitmap; }
});

const makeJob = () => ({ id: "d1", status: "pending", cropPath: "notes/crop.png", originalPath: "notes/page.pdf", cacheKey: "a".repeat(64), promptHash: "b".repeat(64), model: "test-model", updatedAt: 0, createdAt: "2026-01-01T00:00:00.000Z" });
test("generation persists intent before provider call, attachment before completion, and uncertainty blocks auto retry", async () => {
  const order = [], jobs = [];
  const storage = { getCached: async () => undefined, saveJob: async job => { jobs.push(job); order.push(`job:${job.status}`); }, saveAttachment: async (path, bytes, mime) => { order.push("attachment"); assert.match(path, /-diagram-[a-f0-9]{16}-01\.png$/); assert.equal(mime, "image/png"); } };
  const result = await runDiagramGeneration({ job: makeJob(), cropDataUrl: "crop", prompt: "p", storage,
    provider: { generate: async () => { assert.deepEqual(order, ["job:calling"]); return { bytes: new Uint8Array([1, 2]), mime: "image/png" }; } }, clock: () => 1000 });
  assert.equal(result.status, "complete"); assert.equal(result.outputPath, result.generatedPath);
  assert.deepEqual(order, ["job:calling", "job:calling", "attachment", "job:complete"]);
  assert.equal(result.generatedHash, await (async () => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([1, 2])))].map(b => b.toString(16).padStart(2, "0")).join(""))());
  assert.equal(result.attempts[0].status, "complete");

  const uncertain = await runDiagramGeneration({ job: makeJob(), cropDataUrl: "crop", prompt: "p", storage,
    provider: { generate: async () => { throw new Error("connection dropped"); } }, clock: () => 2000 });
  assert.equal(uncertain.status, "manual_retry"); assert.equal(uncertain.attempts[0].status, "uncertain");
  await assert.rejects(runDiagramGeneration({ job: uncertain, cropDataUrl: "crop", prompt: "p", storage,
    provider: { generate: async () => { throw Error("must not auto call"); } } }), /Confirm before manually retrying/);
  const retry = await runDiagramGeneration({ job: uncertain, allowManualRetry: true, cropDataUrl: "crop", prompt: "p", storage,
    provider: { generate: async () => { throw Error("uncertain again"); } }, clock: () => 3000 });
  assert.equal(retry.attempts.length, 2);
});

test("job type guard requires durable cache and prompt hashes", () => {
  assert.equal(isDiagramJob(makeJob()), true);
  assert.equal(isDiagramJob({ ...makeJob(), cacheKey: "bad" }), false);
  assert.equal(isDiagramJob({ ...makeJob(), originalPath: "C:/private/source.note" }), false);
  assert.equal(isDiagramJob({ ...makeJob(), originalPath: "Attachments/has:colon/crop.png" }), false);
  assert.equal(isDiagramJob({ ...makeJob(), originalPath: ".private/crop.png" }), false);
  assert.equal(isDiagramJob({ ...makeJob(), issue: "x".repeat(4001) }), false);
});

test("attempt ceiling blocks dispatch before persisting another intent and provider errors are bounded", async () => {
  let saved = 0, dispatched = 0;
  const storage = { getCached: async () => undefined, saveJob: async () => { saved++; }, saveAttachment: async () => {} };
  const exhausted = { ...makeJob(), attempts: Array.from({ length: 50 }, (_, i) => ({ startedAt: new Date(1000 + i).toISOString(), status: "uncertain" })) };
  await assert.rejects(runDiagramGeneration({ job: exhausted, cropDataUrl: "crop", prompt: "p", storage,
    provider: { generate: async () => { dispatched++; return { bytes: new Uint8Array([1]), mime: "image/png" }; } }, allowManualRetry: true }), /50-attempt/);
  assert.equal(saved, 0); assert.equal(dispatched, 0);
  const failed = await runDiagramGeneration({ job: makeJob(), cropDataUrl: "crop", prompt: "p", storage,
    provider: { generate: async () => { throw new Error("x".repeat(5000)); } } });
  assert.equal(failed.issue.length, 4000);
});
