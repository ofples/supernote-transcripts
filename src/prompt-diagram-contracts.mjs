const record = value => !!value && typeof value === "object" && !Array.isArray(value);
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function ordinaryVaultPath(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 1024 &&
    !/^[\/\\]|[\\:*?"<>|\u0000-\u001f\u007f]/i.test(value) &&
    value.split("/").every(part=>part && part !== "." && part !== ".." && !part.startsWith("."));
}
export function validPromptFileRef(value) {
  return record(value) && ordinaryVaultPath(value.path) && /\.md$/i.test(value.path) &&
    (value.id === undefined || typeof value.id === "string" && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value.id));
}
export function validPromptBindings(value, allowDigest = false) {
  const scopes = allowDigest ? ["recognition","cleanup","diagram","digest"] : ["recognition","cleanup","diagram"];
  return record(value) && Object.entries(value).every(([scope,ref]) =>
    scopes.includes(scope) && validPromptFileRef(ref));
}
export function validPromptFileSnapshot(value) {
  return validPromptFileRef(value) && hash(value.hash) && typeof value.text === "string" &&
    !!value.text.trim() && value.text.length <= 20000;
}
export function validPromptFileProvenance(value) { return validPromptFileRef(value) && hash(value.hash); }
export function validDiagramSettings(value) {
  return record(value) && (value.mode === undefined || ["off","extract","generate"].includes(value.mode)) &&
    (value.preferGenerated === undefined || typeof value.preferGenerated === "boolean") &&
    (value.prompt === undefined || validPromptFileRef(value.prompt));
}
export function validDiagramRegions(value) {
  if (!Array.isArray(value) || value.length > 20) return false;
  const ids = new Set();
  return value.every(region => {
    if (!record(region) || typeof region.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(region.id) || ids.has(region.id) ||
        !Array.isArray(region.bounds) || region.bounds.length !== 4 || !region.bounds.every(Number.isFinite)) return false;
    const [x,y,width,height] = region.bounds;
    ids.add(region.id);
    return x >= 0 && y >= 0 && width > 0 && height > 0 && x+width <= 1 && y+height <= 1;
  });
}
export function validTranscriptDiagram(value) {
  return record(value) && validDiagramRegions([value]) &&
    typeof value.pageId === "string" && !!value.pageId && typeof value.fingerprint === "string" && !!value.fingerprint &&
    ordinaryVaultPath(value.originalPath) && /\.(png|webp)$/i.test(value.originalPath) &&
    (value.originalHash===undefined || hash(value.originalHash)) &&
    ["original","generated"].includes(value.selected) &&
    (value.generatedPath === undefined || ordinaryVaultPath(value.generatedPath) && /\.(png|webp)$/i.test(value.generatedPath)) &&
    (value.selected !== "generated" || !!value.generatedPath) &&
    (value.jobId === undefined || hash(value.jobId)) &&
    (value.generationPending===undefined || typeof value.generationPending==="boolean") &&
    (value.issue === undefined || typeof value.issue === "string" && value.issue.length <= 4000);
}
export function diagramAttachmentLink(path, output, image = true) {
  if (!ordinaryVaultPath(path) || !ordinaryVaultPath(output)) throw Error("Invalid diagram attachment path.");
  const from = output.split("/").slice(0,-1), to = path.split("/");
  let common = 0;
  while (common < from.length && common < to.length && from[common] === to[common]) common++;
  const relative = "../".repeat(from.length-common) + to.slice(common).map(part=>
    encodeURIComponent(part).replace(/[!'()*]/g,char=>"%"+char.charCodeAt(0).toString(16))).join("/");
  return image ? `![Diagram](${relative})` : `[Original diagram](${relative})`;
}
export function diagramBlock(diagram, output) {
  const selected = diagram.selected === "generated" && diagram.generatedPath ? diagram.generatedPath : diagram.originalPath;
  return diagramAttachmentLink(selected,output) + (selected !== diagram.originalPath
    ? `\n\n*AI-generated diagram.* ${diagramAttachmentLink(diagram.originalPath,output,false)}` : "");
}
