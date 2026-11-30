import { build } from "esbuild";
import { pdfWorkerPlugin } from "./build-support/pdf-worker-plugin.mjs";
await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  outfile: "main.js",
  platform: "browser",
  format: "cjs",
  target: "chrome100",
  external: ["obsidian", "fs", "http", "os", "@codemirror/state", "@codemirror/view", "@codemirror/language"],
  loader: { ".txt": "text" },
  minify: true,
  treeShaking: true,
  plugins: [await pdfWorkerPlugin()],
});
