import type { PageProcessorExtension } from "../extension-api";
import { diagramAttachmentLink, diagramBlock } from "../prompt-diagram-contracts.mjs";
import { DIAGRAM_RESPONSE_RULES } from "../prompts.mjs";
import { displayedPageText } from "../provenance.mjs";
import type { DiagramImageSettings, DiagramSettings, NotebookState, TranscriptDiagram } from "../types";

export const diagramsExtension: PageProcessorExtension = {
  id: "diagrams",
  version: "1",
  name: "Diagrams",
  kind: "page",
  order: -100,
  defaults: { mode: "off", preferGenerated: false },
  responseFeatures: ["diagram-regions"],
  description: "Detect diagram regions during recognition; retain crops and optional refined images.",
  prepare: () => ({ instructions: DIAGRAM_RESPONSE_RULES }),
  ui: {
    settings: {
      placements: ["settings", "source-settings"],
      title: "Diagrams",
      enabledControl: false,
      fields: [
        {
          key: "mode", label: "Diagram handling", type: "select",
          options: [
            { value: "off", label: "Off" },
            { value: "extract", label: "Extract original crops" },
            { value: "generate", label: "Extract and generate" },
          ],
        },
        { key: "preferGenerated", label: "Prefer generated diagrams", type: "boolean" },
      ],
      prompt: { label: "Diagram prompt note", scope: "diagram" },
    },
    actions: [{
      id: "review", label: "Review diagrams", placements: ["details", "source-settings"],
      requires: ["file", "transcript"], intent: "open-diagrams",
    }],
  },
};

export const DEFAULT_DIAGRAM_IMAGE_SETTINGS: Readonly<DiagramImageSettings> = {
  endpoint: "https://api.openai.com/v1/images/edits",
  model: "gpt-image-1.5",
  dailyLimit: 10,
};

export const DEFAULT_DIAGRAM_REFINEMENT_PROMPT =
  "Refine this diagram for readability. Preserve every label, connection, direction and meaning. Do not add facts, infer missing labels or change its structure. Keep uncertain or illegible content uncertain.";

export function diagramMode(global?: DiagramSettings, rule?: DiagramSettings) {
  return rule?.mode ?? global?.mode ?? "off";
}

/** Retain the byte layout used by existing diagram recognition entries. */
export function diagramRecipePayload(base: string, output: string, attachmentsFolder: string) {
  return JSON.stringify([
    base, "diagram-extraction-v1", DIAGRAM_RESPONSE_RULES,
    output.split("/").slice(0, -1).join("/"), attachmentsFolder,
  ]);
}

export function checkedDiagramImageSettings(settings: DiagramImageSettings): DiagramImageSettings {
  let url: URL;
  try {
    url = new URL(settings.endpoint);
  } catch {
    throw Error("Enter a valid image API endpoint.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || settings.endpoint.length > 256) {
    throw Error("Use an HTTPS image endpoint without credentials or query parameters.");
  }
  if (typeof settings.model !== "string" || !settings.model.trim() || settings.model.length > 120 || /[\u0000-\u001f]/.test(settings.model)) {
    throw Error("Enter an image model name within 120 characters.");
  }
  if (!Number.isSafeInteger(settings.dailyLimit) || settings.dailyLimit < 0 || settings.dailyLimit > 1000) {
    throw Error("Choose a daily image request limit from 0 to 1,000.");
  }
  return { endpoint: settings.endpoint, model: settings.model.trim(), dailyLimit: settings.dailyLimit };
}

export function diagramEntries(state?: NotebookState): TranscriptDiagram[] {
  if (!state) return [];
  return state.desired.flatMap(page => state.pages[page.id]?.fingerprint === page.fingerprint
    ? (state.pages[page.id].recognition?.diagrams ?? []).map(diagram =>
      JSON.parse(JSON.stringify(state.diagramOverrides?.[`${page.id}/${diagram.id}`] ?? diagram)))
    : []);
}

export function hasDiagramIssue(state: NotebookState) {
  return state.desired.some(page => state.pages[page.id]?.fingerprint === page.fingerprint &&
    (!!state.pages[page.id].recognition?.diagramIssue || Object.values(state.diagramOverrides ?? {})
      .some(item => item.pageId === page.id && item.fingerprint === page.fingerprint && !!item.issue)));
}

export function replaceDiagram(
  state: NotebookState,
  previous: TranscriptDiagram,
  next: TranscriptDiagram,
  pageBody: (text: string) => string,
) {
  const page = state.pages[previous.pageId];
  if (!page || page.fingerprint !== previous.fingerprint) {
    throw Error("This diagram's page changed. Update the source before choosing a version.");
  }
  const oldBlock = diagramBlock(previous, state.output);
  const newBlock = diagramBlock(next, state.output);
  if (oldBlock !== newBlock) {
    const descriptor = state.desired.find(item => item.id === previous.pageId)!;
    const displayed = displayedPageText(state, descriptor).text;
    if (displayed.split(oldBlock).length !== 2) {
      next = {
        ...previous,
        issue: "The diagram link was edited in the transcript. Your text was preserved. Restore the original link before choosing a version.",
      };
    } else {
      const text = displayed.replace(oldBlock, newBlock);
      (state.editedPages ??= {})[previous.pageId] = { fingerprint: page.fingerprint, baseText: pageBody(page.text), text };
    }
  }
  (state.diagramOverrides ??= {})[`${previous.pageId}/${previous.id}`] = JSON.parse(JSON.stringify(next));
}

export function rebaseDiagramLinks(state: NotebookState, text: string, destination: string) {
  if (destination === state.output) return text;
  const paths = new Set(state.desired.flatMap(page => [
    ...(state.pages[page.id]?.recognition?.diagrams ?? []),
    ...Object.values(state.diagramOverrides ?? {}).filter(item => item.pageId === page.id),
  ]).flatMap(item => [item.originalPath, ...(item.generatedPath ? [item.generatedPath] : [])]));
  for (const path of paths) {
    for (const image of [true, false]) {
      text = text.split(diagramAttachmentLink(path, state.output, image)).join(diagramAttachmentLink(path, destination, image));
    }
  }
  return text;
}
