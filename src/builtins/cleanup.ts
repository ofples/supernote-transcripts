import { cleanupInput, cleanupPages, DEFAULT_CLEANUP_PROMPT } from "../cleanup.mjs";
import type { SourceProcessorExtension, SourceProcessorRunOptions } from "../extension-api";
import { diagramBlock } from "../prompt-diagram-contracts.mjs";
import { displayedPageText } from "../provenance.mjs";
import type { NotebookState, TranscriptDiagram } from "../types";

export const cleanupExtension: SourceProcessorExtension = {
  id: "cleanup",
  version: "1",
  name: "Cleanup",
  kind: "source",
  output: "copy",
  defaults: { instructions: DEFAULT_CLEANUP_PROMPT },
  prepare: context => context.prompt ?? DEFAULT_CLEANUP_PROMPT,
  ui: {
    settings: {
      placements: ["settings", "source-settings"],
      title: "Cleanup",
      enabledControl: false,
      fields: [{
        key: "instructions", label: "Default cleanup instructions", type: "textarea",
        placements: ["settings"], advanced: true, maxLength: 20000,
      }],
      prompt: { label: "Cleanup prompt note", scope: "cleanup" },
    },
    actions: [{
      id: "cleanup", label: "Clean up transcript", placements: ["details", "source-settings"],
      requires: ["file", "transcript", "complete", "idle", "ai"], intent: "open-cleanup",
    }],
  },
};

export function cleanupCopyOptions(options: SourceProcessorRunOptions) {
  if (options.settings !== undefined) throw Error("Use the existing cleanup options for this extension.");
  return { saveCopy: true, copyPath: options.copyPath, model: options.model, promptFile: options.promptFile };
}

export function managedCleanupPrompt(
  state: NotebookState,
  current: string,
  recognitionPrompt: string,
  reference: string,
  defaultPrompt: string,
  extraInstructions?: string,
) {
  const prompt = cleanupInput(state, current, recognitionPrompt, reference, { defaultPrompt, extraInstructions }) +
    "\n\nPreserve every diagram Markdown image, its link destination, its AI-generated label and original-diagram link exactly in the same page and reading-order position. Do not describe or invent diagram content; only its existing textual context is available.";
  if (prompt.length > 400000) {
    throw Error("This document and its references exceed the single-pass cleanup size limit. No request was sent.");
  }
  return prompt;
}

export function managedCleanupPages(raw: string, state: NotebookState, current: string, diagrams: TranscriptDiagram[]) {
  const cleaned = cleanupPages(raw, state, current);
  for (const diagram of diagrams) {
    const block = diagramBlock(diagram, state.output);
    const previous = displayedPageText(state, state.desired.find(page => page.id === diagram.pageId)!).text;
    if (previous.includes(block) && previous.split(block).length !== cleaned[diagram.pageId].text.split(block).length) {
      throw Error("Cleanup changed or removed a diagram attachment. Your current transcript and images were preserved.");
    }
  }
  return cleaned;
}
