import type { PageProcessorExtension } from "../extension-api";

// Convert only paired, unambiguous TeX delimiters. Leave existing Markdown
// math, links, escaped literals and code verbatim, including incomplete fences.
export function normalizeEquations(text: string): string {
  const protectedOrMath = /^(\x20{0,3})(```+|~~~+)[^\n]*\n[\s\S]*?(?:^\x20{0,3}\2[ \t]*\r?$|(?![\s\S]))|(`+)[\s\S]*?\3|!?\[\[.*?\]\]|!?\[.*?\]\([^)\n]*\)|\\\\|\\\$|\$\$[\s\S]*?\$\$|\$[^\n$]+\$|\\\(([^$\n]+?)\\\)|\\\[([^$]+?)\\\]/gm;
  return text.replace(protectedOrMath, (raw, _indent, _fence, _ticks, inline, block, offset) => {
    const body = (inline ?? block)?.trim();
    if (!body || /\\[()[\]]|\n\s*\n|`/.test(body)) return raw;
    if (inline !== undefined) return "$" + body + "$";
    const before = text.slice(0, offset).split("\n").pop()!;
    const after = text.slice(offset + raw.length).split("\n", 1)[0];
    if (before.trim() || after.trim()) return raw;
    return "$$\n" + body + "\n$$";
  });
}

export const equationsExtension: PageProcessorExtension = {
  id: "equations", version: "1", name: "Math and equations", kind: "page",
  enabledByDefault: false,
  defaults: { alignSteps: true },
  validateSettings({ alignSteps }) {
    if (alignSteps !== undefined && typeof alignSteps !== "boolean") throw Error("Invalid equation alignment setting.");
  },
  ui: { settings: {
    title: "Math and equations", placements: ["settings", "source-settings"], enabledControl: true,
    fields: [{ key: "alignSteps", label: "Align multi-line derivations", type: "boolean" }],
    prompt: { label: "Math prompt note", scope: "recognition" },
  } },
  prepare({ settings }) {
    return { instructions: [
      "Transcribe handwritten mathematics faithfully as Obsidian MathJax. Use $...$ inline and $$ on separate lines around display equations.",
      "Preserve fractions, roots, matrices, indices, limits, units, line order and equation numbers. Never solve, simplify, correct or infer missing steps.",
      "Mark illegible symbols with [...] and keep surrounding prose, currency, code and diagram references unchanged.",
      settings.alignSteps ? "Use \\begin{aligned} ... \\end{aligned} inside display math for aligned derivations." : "Keep each displayed step separate.",
    ].join("\n") };
  },
  process: ({ text }) => normalizeEquations(text),
};
