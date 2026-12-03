import type { PageProcessorExtension } from "../../src/extension-api";

/** Example only. Visual-recognition instructions, not AI-off text extraction. */
export const mathPageProcessor: PageProcessorExtension = {
  id: "acme-math-reading",
  version: "1.0.0",
  name: "Math reading instructions",
  kind: "page",
  enabledByDefault: false,
  defaults: { preserveNotation: true },
  validateSettings(settings) {
    if (settings.preserveNotation !== undefined && typeof settings.preserveNotation !== "boolean") {
      throw new Error("preserveNotation must be true or false.");
    }
  },
  async prepare(context) {
    if (context.signal.aborted) throw new Error("Processing cancelled.");
    return {
      instructions: [
        "Interpret handwritten mathematical notation on this page.",
        "Preserve symbols, variable names, subscripts, superscripts, and line order.",
        "Use readable Markdown and LaTeX delimiters for equations.",
        "Mark genuinely uncertain symbols explicitly; do not silently invent steps.",
      ].join("\n"),
    };
  },
  process({ text }) {
    // The host calls this after validating recognized or reconciled Markdown.
    return text.trim();
  },
};
