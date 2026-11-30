import { validPromptReference } from "./prompt-library.mjs";
import { validPromptFileProvenance, validTranscriptDiagram } from "./prompt-diagram-contracts.mjs";

/** Readable provenance is optional for historical results; never invent dates. */
export function validRecognition(value) {
  return !!value && ["api", "subscription"].includes(value.provider) &&
    typeof value.model === "string" && !!value.model.trim() && value.model.length <= 200 &&
    !/[\u0000-\u001f]/.test(value.model) && ["fast", "balanced", "careful"].includes(value.quality) &&
    typeof value.recognizedAt === "string" && Number.isFinite(Date.parse(value.recognizedAt)) &&
    [value.promptHash, value.glossaryHash].every(x => typeof x === "string" && /^[a-f0-9]{64}$/.test(x)) &&
    (value.promptRevision === undefined || validPromptReference(value.promptRevision)) &&
    (value.promptFile === undefined || validPromptFileProvenance(value.promptFile)) &&
    (value.diagrams === undefined || Array.isArray(value.diagrams) && value.diagrams.length <= 20 && value.diagrams.every(validTranscriptDiagram) && new Set(value.diagrams.map(item=>item.id)).size===value.diagrams.length) &&
    (value.diagramExtractionVersion===undefined || value.diagramExtractionVersion===1) &&
    (value.diagramIssue===undefined || typeof value.diagramIssue==="string" && value.diagramIssue.length<=4000);
}
export function recognitionFields(value) {
  if (!validRecognition(value)) throw Error("Invalid page recognition metadata.");
  const { provider, model, quality, recognizedAt, promptHash, glossaryHash, promptRevision, promptFile, diagrams, diagramExtractionVersion, diagramIssue } = value;
  return { provider, model, quality, recognizedAt, promptHash, glossaryHash, ...(promptRevision ? { promptRevision } : {}),
    ...(promptFile ? {promptFile} : {}), ...(diagrams ? {diagrams} : {}),
    ...(diagramExtractionVersion?{diagramExtractionVersion}:{}),...(diagramIssue?{diagramIssue}:{}) };
}
/** Provisional OCR never enters the successful AI cache or pending-page decisions. */
export function pageTextLayer(notebook, page) {
  const ai = notebook.pages[page.id], ocr = notebook.deviceOcr?.[page.id];
  if (ai?.fingerprint === page.fingerprint) return { text: ai.text, provisional: false, stale: false };
  if (ocr?.fingerprint === page.fingerprint && ocr.text?.trim()) return { text: ocr.text, provisional: true, stale: false };
  if (ai?.text) return { text: ai.text, provisional: false, stale: true };
  return { text: "", provisional: false, stale: false };
}
export function displayedPageText(notebook, page) {
  const edited = notebook.editedPages?.[page.id];
  if (edited && typeof edited.text === "string")
    return { text: edited.text, provisional: false, stale: edited.fingerprint !== page.fingerprint,
      cleaned: false, edited: true };
  const layer = pageTextLayer(notebook, page), cleaned = notebook.cleanedPages?.[page.id];
  if (!layer.stale && cleaned?.fingerprint === page.fingerprint && cleaned.baseText === layer.text)
    return { ...layer, text: cleaned.text, cleaned: true };
  return { ...layer, cleaned: false };
}
