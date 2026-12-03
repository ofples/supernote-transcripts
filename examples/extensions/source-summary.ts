import type { SourceProcessorExtension, TranscriptsExtensionsV1 } from "../../src/extension-api";

/** Example only. The host owns provider calls, budgets, queueing, and copy output. */
export const sourceSummary: SourceProcessorExtension = {
  id: "acme-source-summary",
  version: "1.0.0",
  name: "Source summary",
  kind: "source",
  output: "copy",
  defaults: { length: "short" },
  validateSettings(settings) {
    if (settings.length !== undefined && !["short", "detailed"].includes(String(settings.length))) {
      throw new Error("length must be short or detailed.");
    }
  },
  prepare(context) {
    const length = context.settings.length === "detailed" ? "detailed" : "short";
    return [
      `Create a ${length} summary of this Markdown source.`,
      "Preserve its factual meaning and distinguish explicit statements from uncertainty.",
      `Source format: ${context.format}. Page count: ${context.pages.length}.`,
    ].join("\n");
  },
  process({ text }) {
    return text.trim() + "\n";
  },
};

export async function registerSummary(api: TranscriptsExtensionsV1, sourcePath: string) {
  const dispose = api.register(sourceSummary);
  await api.configure("acme-source-summary", {
    enabled: true,
    settings: { length: "short" },
  });
  // A source override would pass the exact rule.source path here. If that
  // configured source is a folder, the override applies to its contained files.
  await api.processSource("acme-source-summary", sourcePath);
  return dispose;
}
