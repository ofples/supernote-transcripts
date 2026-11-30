import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { pdfWorkerPlugin } from "../build-support/pdf-worker-plugin.mjs";

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require("playwright");
} catch (localError) {
  const moduleRoot = process.env.PLAYWRIGHT_MODULE_ROOT;
  if (!moduleRoot) throw new Error("Playwright is not resolvable. Set PLAYWRIGHT_MODULE_ROOT to its parent directory.", { cause: localError });
  playwright = require(join(moduleRoot, "playwright"));
}

const bundle = await build({
  entryPoints: ["src/pdf-reader.ts"],
  bundle: true,
  platform: "browser",
  format: "cjs",
  target: "chrome100",
  external: ["fs"],
  minify: true,
  write: false,
  plugins: [await pdfWorkerPlugin()],
});
const fixture = await PDFDocument.create();
const font = await fixture.embedFont(StandardFonts.Helvetica);
const expectedText = "Synthetic PDF text";
fixture.addPage([240, 320]).drawText(expectedText, { x: 20, y: 260, font });
const bytes = Array.from(await fixture.save());
const origin = "https://pdf-background.invalid/";
const browser = await playwright.chromium.launch({
  headless: true,
  ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: resolve(process.env.CHROME_EXECUTABLE_PATH) } : {}),
});

async function render(suppressFrames) {
  const page = await browser.newPage();
  try {
    // Fulfill the synthetic secure origin locally and block every external request.
    await page.route("**/*", route => route.request().url() === origin
      ? route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
      : route.abort());
    await page.goto(origin);
    return await page.evaluate(async ({ code, bytes, suppressFrames }) => {
      let animationFrameRequests = 0;
      if (suppressFrames) window.requestAnimationFrame = () => ++animationFrameRequests;
      const module = { exports: {} };
      new Function("module", code)(module);
      const { PdfReadOnlySource, disposePdfRuntime } = module.exports;
      const data = new Uint8Array(bytes);
      const stat = { mtimeMs: 1, ctimeMs: 1, ino: 1, size: data.length, isFile: () => true };
      const source = new PdfReadOnlySource({
        lstat: async () => stat,
        open: async () => ({
          stat: async () => stat,
          close: async () => {},
          async read(buffer, offset, length, position) {
            const slice = data.subarray(position, position + length);
            buffer.set(slice, offset);
            return { bytesRead: slice.length };
          },
        }),
      });
      async function check() {
        const opened = await source.open("C:/Synthetic.pdf");
        try {
          return {
            pages: opened.descriptor.pages,
            text: await opened.readText(1),
            png: await opened.render(1),
            animationFrameRequests,
          };
        } finally {
          opened.close();
          await disposePdfRuntime();
        }
      }
      let timer;
      try {
        const deadline = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`PDF render stalled after ${animationFrameRequests} animation-frame requests.`)), 5000);
        });
        return await Promise.race([check(), deadline]);
      } finally {
        clearTimeout(timer);
      }
    }, { code: bundle.outputFiles[0].text, bytes, suppressFrames });
  } finally {
    await page.close();
  }
}

try {
  const foreground = await render(false);
  const background = await render(true);
  assert.equal(background.animationFrameRequests, 0);
  assert.equal(background.pages.length, 1);
  assert.match(background.pages[0].fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(background.text, expectedText);
  assert.match(background.png, /^data:image\/png;base64,/);
  assert.deepEqual(background, foreground);
  console.log("PDF text, fingerprint, and PNG match when animation frames are suspended.");
} finally {
  await browser.close();
}
