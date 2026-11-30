import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

/** Embed PDF.js's matching worker in the single Obsidian main.js deliverable. */
export async function pdfWorkerPlugin() {
  const worker = await build({
    entryPoints: ["node_modules/pdfjs-dist/build/pdf.worker.mjs"],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "chrome100",
    minify: true,
    write: false,
  });
  let source = worker.outputFiles[0]?.text;
  if (!source) throw new Error("PDF.js worker bundle was not produced.");
  const fallbacks = {};
  for (const name of ["jbig2_nowasm_fallback.js", "openjpeg_nowasm_fallback.js"]) {
    const bytes = await readFile(resolve("node_modules/pdfjs-dist/wasm", name));
    fallbacks[name] = bytes.toString("base64");
  }
  const fallbackImport = /await import\(`\$\{[^}]+\}\$\{this\._noWasmFilename\}`\)/;
  if (!fallbackImport.test(source)) throw new Error("Could not locate PDF.js no-WASM decoder import.");
  const fallbackLoader = `const __pdfjsNoWasmFallbacks=${JSON.stringify(fallbacks)};\n` +
    `const __pdfjsLoadedFallbacks=new Map();\n` +
    `const __pdfjsLoadNoWasmFallback=name=>{if(!__pdfjsLoadedFallbacks.has(name)){const encoded=__pdfjsNoWasmFallbacks[name];if(!encoded)throw new Error("Unsupported PDF image decoder: "+name);const binary=atob(encoded),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);const url=URL.createObjectURL(new Blob([bytes],{type:"text/javascript"}));__pdfjsLoadedFallbacks.set(name,import(url).finally(()=>URL.revokeObjectURL(url)));}return __pdfjsLoadedFallbacks.get(name);};\n`;
  source = `${fallbackLoader}${source.replace(fallbackImport, "__pdfjsLoadNoWasmFallback(this._noWasmFilename)")}`;
  return {
    name: "pdfjs-inline-worker",
    setup(build) {
      build.onLoad({ filter: /[\\/]pdfjs-dist[\\/]build[\\/]pdf\.mjs$/ }, async ({ path }) => {
        const source = await readFile(path, "utf8");
        // Obsidian can continue indexing after its window becomes hidden. PDF.js's
        // display renderer otherwise waits forever for a background-window rAF.
        // Keep display intent/pixels and use its existing non-rAF scheduling path.
        const scheduling = /useRequestAnimationFrame: !intentPrint\b/g;
        if ([...source.matchAll(scheduling)].length !== 1)
          throw new Error("Could not locate the PDF.js display render scheduler.");
        return { contents: source.replace(scheduling, "useRequestAnimationFrame: false"), loader: "js" };
      });
      build.onResolve({ filter: /^pdfjs-worker-source$/ }, () => ({ path: "worker", namespace: "pdfjs-worker" }));
      build.onLoad({ filter: /.*/, namespace: "pdfjs-worker" }, () => ({
        contents: `export default ${JSON.stringify(source)};`,
        loader: "js",
      }));
    },
  };
}
