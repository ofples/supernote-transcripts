import type { FileInputExtension, ReadOnlySource } from "../../src/extension-api";

/**
 * Minimal contract outline for a text-only reader. Implement vaultTextSource
 * in your plugin; it must enumerate/read only the claimed suffix and expose
 * stable revision and page fingerprints. No image preview is required. Input
 * reader options/configuration are extension-wide, not per-source or prompt-file based.
 */
declare const vaultTextSource: ReadOnlySource;

export const textInput: FileInputExtension = {
  id: "acme-text-input",
  version: "1.0.0",
  name: "Plain text input",
  kind: "input",
  extensions: [".transcript.txt"],
  platforms: ["desktop"],
  preview: "none",
  content: "text",
  createReader(context) {
    context.reportProgress("ready", "Plain text reader is ready");
    return vaultTextSource;
  },
};
