import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import test from "node:test";

const out = fileURLToPath(new URL("../test-artifacts/diagram-provider-test.cjs", import.meta.url));
await build({ entryPoints: ["src/diagram-image-provider.ts"], bundle: true, platform: "node", outfile: out });
const { createOpenAIImageProvider } = (await import(pathToFileURL(out).href)).default;
const tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pWQAAAAASUVORK5CYII=";

test("OpenAI image adapter sends edit multipart data and returns validated PNG bytes", async () => {
  let call;
  const provider = createOpenAIImageProvider({ apiKey: "secret-test-key", requestUrl: async (url, options) => {
    call = { url, options };
    return { status: 200, json: async () => ({ data: [{ b64_json: tinyPng }] }) };
  } });
  const result = await provider.generate({ cropDataUrl: `data:image/png;base64,${tinyPng}`, prompt: "clean diagram", model: "gpt-image-1", options: { quality: "high", size: "1024x1024" } });
  assert.equal(call.url, "https://api.openai.com/v1/images/edits");
  assert.equal(call.options.headers.Authorization, "Bearer secret-test-key");
  assert.equal(call.options.body.get("prompt"), "clean diagram");
  assert.equal(call.options.body.get("model"), "gpt-image-1");
  assert.equal(call.options.body.get("quality"), "high");
  assert.equal(call.options.body.get("size"), "1024x1024");
  assert.equal(result.mime, "image/png");
  assert.ok(result.bytes.length > 8);
});

test("provider rejects malformed inputs and response images", async () => {
  const provider = createOpenAIImageProvider({ apiKey: "key", requestUrl: async () => ({ status: 200, json: async () => ({ data: [{ b64_json: "aGVsbG8=" }] }) }) });
  await assert.rejects(provider.generate({ cropDataUrl: "not-an-image", prompt: "x", model: "m" }), /base64 PNG/);
  await assert.rejects(provider.generate({ cropDataUrl: `data:image/png;base64,${tinyPng}`, prompt: "x", model: "m" }), /valid PNG/);
  const badStatus = createOpenAIImageProvider({ apiKey: "key", requestUrl: async () => ({ status: 502, json: async () => ({}) }) });
  await assert.rejects(badStatus.generate({ cropDataUrl: `data:image/png;base64,${tinyPng}`, prompt: "x", model: "m" }), /HTTP 502/);
});
