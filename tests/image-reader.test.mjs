import assert from "node:assert/strict";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { build } from "esbuild";
import test from "node:test";

const work = fileURLToPath(new URL("../test-artifacts/", import.meta.url));
await mkdir(work,{recursive:true});
await build({entryPoints:["src/image-reader.ts"],bundle:true,platform:"node",
  outfile:work+"image-reader-test.cjs"});
globalThis.self = globalThis;
const {ImageReadOnlySource, imageInfo} = (await import(pathToFileURL(work+"image-reader-test.cjs").href)).default;

test("desktop image formats inspect dimensions from real encoded files", () => {
  const canvas = createCanvas(24,12);
  for (const type of ["image/png","image/jpeg","image/webp"])
    assert.deepEqual(imageInfo(canvas.toBuffer(type)),{mime:type,width:24,height:12});
  assert.throws(()=>imageInfo(new Uint8Array([0xff,0xd8,0xff,0xc0])),/damaged/);
});

test("image preview renders locally and a replaced file invalidates the read", async () => {
  const path = (work+"source-preview.png").replaceAll("\\","/");
  const image = createCanvas(24,12);
  const context = image.getContext("2d");
  context.fillStyle = "blue";
  context.fillRect(0,0,24,12);
  await writeFile(path,image.toBuffer("image/png"));
  const oldDocument = globalThis.document, oldDecoder = globalThis.createImageBitmap;
  globalThis.document = { createElement: tag => {
    assert.equal(tag,"canvas");
    return createCanvas(1,1);
  } };
  globalThis.createImageBitmap = async blob => {
    const decoded = await loadImage(Buffer.from(await blob.arrayBuffer()));
    decoded.close = () => {};
    return decoded;
  };
  try {
    const reader = new ImageReadOnlySource();
    const opened = await reader.open(path);
    const page = opened.descriptor.pages[0];
    assert.match(await opened.render(1),/^data:image\/jpeg;base64,/);
    assert.equal(page.id,"image:1");
    context.fillStyle = "black";
    context.fillRect(0,0,24,12);
    await writeFile(path,image.toBuffer("image/png"));
    await assert.rejects(opened.render(1),/changed/);
    opened.close();
    const replaced = await reader.open(path);
    assert.notEqual(replaced.descriptor.pages[0].fingerprint,page.fingerprint);
    replaced.close();
  } finally {
    globalThis.document = oldDocument;
    globalThis.createImageBitmap = oldDecoder;
    await unlink(path);
  }
});
