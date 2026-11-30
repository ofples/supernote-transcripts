import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { pdfWorkerPlugin } from "../build-support/pdf-worker-plugin.mjs";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";

globalThis.DOMMatrix ??= DOMMatrix;
globalThis.ImageData ??= ImageData;
globalThis.Path2D ??= Path2D;
globalThis.self ??= globalThis;

const bundlePath = join(process.cwd(), "tests", `.pdf-reader-test-${process.pid}.mjs`);
await build({
  entryPoints: ["src/pdf-reader.ts"], bundle: true, platform: "browser", target: "chrome100", format: "esm", outfile: bundlePath,
  external: ["fs", "pdfjs-dist/build/pdf.mjs"],
  plugins: [await pdfWorkerPlugin()],
});
const bundledSource = await fs.readFile(bundlePath, "utf8");
assert.match(bundledSource, /jbig2_nowasm_fallback\.js/);
assert.match(bundledSource, /openjpeg_nowasm_fallback\.js/);
let PdfReadOnlySource;
try {
  ({ PdfReadOnlySource } = await import(pathToFileURL(bundlePath).href));
} catch (error) { throw new Error(`PDF adapter bundle failed to load: ${error?.message ?? error}`); }
finally { await fs.rm(bundlePath, { force: true }); }

async function makePdf(secondText = "Rotated selectable text") {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const portrait = pdf.addPage([612, 792]);
  portrait.drawText("Selectable text on page one", { x: 72, y: 720, size: 18, font });
  const landscape = pdf.addPage([612, 792]);
  landscape.setRotation(degrees(90));
  landscape.drawText(secondText, { x: 72, y: 720, size: 18, font });
  return new Uint8Array(await pdf.save());
}

async function fixture(t, bytes) {
  const root = await fs.mkdtemp(join(tmpdir(), "nomad-pdf-reader-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const path = join(root, "sample.pdf");
  await fs.writeFile(path, bytes);
  return path;
}

const runtime = {
  async open(bytes) {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, useWasm: false, useWorkerFetch: false, useSystemFonts: true, enableXfa: false });
    return task.promise.then(document => ({ document, destroy: () => task.destroy() }));
  },
  canvas() { return createCanvas(1, 1); },
};

test("opens real synthetic PDFs, reads selectable text, normalizes page rotation, and rasterizes on demand", async (t) => {
  const bytes = await makePdf();
  const path = await fixture(t, bytes);
  const source = new PdfReadOnlySource(fs, undefined, runtime);
  assert.equal(source.supportsDocument(path), true);
  assert.equal(source.supportsDocument(path.replace(/\.pdf$/, ".note")), false);
  const opened = await source.open(path);
  assert.equal(opened.descriptor.pages.length, 2);
  assert.equal(opened.descriptor.width, 612);
  assert.equal(opened.descriptor.height, 792);
  assert.match(await opened.readText(1), /Selectable text on page one/);
  assert.match(await opened.readText(2), /Rotated selectable text/);
  const image = await opened.render(2);
  assert.match(image, /^data:image\/png;base64,/);
  opened.close();
  await assert.rejects(opened.readText(1), /closed/);
});

test("keeps page identities and fingerprints stable for an unchanged document", async (t) => {
  const path = await fixture(t, await makePdf());
  const source = new PdfReadOnlySource(fs, undefined, runtime);
  const first = await source.open(path);
  const second = await source.open(path);
  assert.deepEqual(second.descriptor.pages, first.descriptor.pages);
  assert.notEqual(first.descriptor.pages[0].id, first.descriptor.pages[1].id);
  first.close(); second.close();
});

test("keeps an unchanged page fingerprint when another page changes", async (t) => {
  const path = await fixture(t, await makePdf());
  const source = new PdfReadOnlySource(fs, undefined, runtime);
  const before = await source.open(path);
  const original = before.descriptor.pages.map(page => ({ ...page }));
  before.close();
  const stat = await fs.stat(path);
  await fs.writeFile(path, await makePdf("Changed page two content"));
  await fs.utimes(path, stat.atime, new Date(stat.mtimeMs + 3000));
  const after = await source.open(path);
  assert.equal(after.descriptor.pages[0].id, original[0].id);
  assert.equal(after.descriptor.pages[0].fingerprint, original[0].fingerprint);
  assert.equal(after.descriptor.pages[1].id, original[1].id);
  assert.notEqual(after.descriptor.pages[1].fingerprint, original[1].fingerprint);
  after.close();
});
