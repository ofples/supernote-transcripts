export class AndroidReadOnlySource {}
export class DesktopReadOnlySource {}
export function normalizeDesktopSource(path) { return path; }
export async function desktopDocumentRevision() { throw Error("Supply a fixture reader."); }
export async function listDesktopDocuments() { throw Error("Supply a fixture reader."); }
export async function readDesktopDocument() { throw Error("Supply a fixture reader."); }
