export class AndroidReadOnlySource {
  async list(...args) { return (await globalThis.__runtimeInputFixtureReader?.list(...args)??[]).filter(entry=>/\.note$/i.test(entry.path)); }
  revision(...args) { return globalThis.__runtimeInputFixtureReader.revision(...args); }
  open(...args) { return globalThis.__runtimeInputFixtureReader.open(...args); }
}
export class DesktopReadOnlySource extends AndroidReadOnlySource {}
export function normalizeDesktopSource(path) { return path; }
export async function desktopDocumentRevision() { throw Error("Supply a fixture reader."); }
export async function listDesktopDocuments() { throw Error("Supply a fixture reader."); }
export async function readDesktopDocument() { throw Error("Supply a fixture reader."); }
