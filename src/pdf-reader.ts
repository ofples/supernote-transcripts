import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/build/pdf.mjs";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { desktopDocumentRevision, listDesktopDocuments, readDesktopDocument, type DesktopReadFS } from "./desktop-reader";
import type { DocumentSourceAdapter } from "./document-source";
import type { NotebookCheckOptions, OpenNotebook, PageDescriptor, ReadOnlySource } from "./types";
import workerSource from "pdfjs-worker-source";

const MAX_PDF_BYTES = 256 * 1024 * 1024;
const MAX_PAGES = 2000;
const MAX_RENDER_PIXELS = 4_000_000;
const MAX_CANVAS_EDGE = 4096;
const PAGE_ID_LIMIT = 128;
let workerBlobUrl: string | undefined;
const activeTasks = new Set<{ destroy(): Promise<void> }>();
const pdfIndexCache = new Map<string, { revision: string; pages: PageDescriptor[]; width: number; height: number }>();

function ensureWorker() {
  if (!workerBlobUrl) workerBlobUrl = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
  GlobalWorkerOptions.workerSrc = workerBlobUrl;
}

export type PdfCanvas = HTMLCanvasElement;

export interface PdfRuntime {
  open(bytes: Uint8Array): Promise<{ document: PDFDocumentProxy; destroy(): Promise<void> }>;
  canvas(): PdfCanvas;
}

/** Injectable seam keeps filesystem reads and PDF parsing independently testable. */
export const browserPdfRuntime: PdfRuntime = {
  async open(bytes) {
    ensureWorker();
    const task = getDocument({
      data: bytes,
      isEvalSupported: false,
      useWasm: false,
      useWorkerFetch: false,
      useSystemFonts: true,
      enableXfa: false,
      stopAtErrors: true,
    });
    activeTasks.add(task);
    try {
      const document = await task.promise;
      let destroyed = false;
      return { document, async destroy() {
        if (destroyed) return;
        destroyed = true;
        activeTasks.delete(task);
        await task.destroy();
      } };
    } catch (error) {
      activeTasks.delete(task);
      await task.destroy().catch(() => {});
      throw error;
    }
  },
  canvas() { return document.createElement("canvas"); },
};

/** Release open PDF workers and the one Blob URL owned by this module. */
export async function disposePdfRuntime() {
  const tasks = [...activeTasks];
  activeTasks.clear();
  await Promise.all(tasks.map(task => task.destroy().catch(() => {})));
  pdfIndexCache.clear();
  if (workerBlobUrl) {
    if (GlobalWorkerOptions.workerSrc === workerBlobUrl) GlobalWorkerOptions.workerSrc = "";
    URL.revokeObjectURL(workerBlobUrl);
    workerBlobUrl = undefined;
  }
}

function canvasFor(view: { width: number; height: number }, maxPixels: number, runtime: PdfRuntime, desiredScale = 2) {
  const factor = Math.min(desiredScale,
    Math.sqrt(maxPixels / Math.max(1, view.width * view.height)),
    MAX_CANVAS_EDGE / Math.max(1, view.width), MAX_CANVAS_EDGE / Math.max(1, view.height));
  const canvas = runtime.canvas();
  canvas.width = Math.max(1, Math.floor(view.width * factor));
  canvas.height = Math.max(1, Math.floor(view.height * factor));
  return { canvas, scale: factor };
}

async function digest(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function pageId(page: PDFPageProxy, number: number) {
  const ref = page.ref;
  if (ref && Number.isSafeInteger(ref.num) && Number.isSafeInteger(ref.gen))
    return `pdf:${ref.num}:${ref.gen}`;
  return `pdf:page:${number}`;
}

async function fingerprint(page: PDFPageProxy, runtime: PdfRuntime) {
  const view = page.getViewport({ scale: 1 });
  const { canvas, scale } = canvasFor(view, MAX_RENDER_PIXELS, runtime);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("PDF page image could not be prepared.");
  try {
    await page.render({ canvas, canvasContext: context, viewport: page.getViewport({ scale }), intent: "display" }).promise;
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const text = await page.getTextContent({ includeMarkedContent: false });
    const words = text.items.flatMap((item) => "str" in item ? [item.str + ("hasEOL" in item && item.hasEOL ? "\n" : " ")] : []).join("");
    const label = new TextEncoder().encode(`${page.rotate}|${view.width.toFixed(3)}x${view.height.toFixed(3)}|${words}\u0000`);
    const combined = new Uint8Array(label.length + pixels.length);
    combined.set(label); combined.set(pixels, label.length);
    return digest(combined);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function selection(options: NotebookCheckOptions | undefined, pages: PageDescriptor[]) {
  if (!options || options.mode === "all" || !options.previous.length) return { mode: "all" as const, checkedPageIds: pages.map(p => p.id) };
  const old = new Set(options.previous.map(page => page.id));
  const pending = new Set(options.pendingPageIds ?? []);
  const firstRecent = Math.max(0, pages.length - Math.max(0, Math.floor(options.recentPages || 0)));
  const checkedPageIds = pages.flatMap((page, i) => {
    if (!old.has(page.id) || pending.has(page.id) || (options.mode === "recent" && i >= firstRecent)) return [page.id];
    return [];
  });
  return { mode: options.mode, checkedPageIds };
}

/** Local, read-only PDF source. All pages are parsed one at a time; raster
 * scratch canvases are released immediately and only rendered output is kept. */
export class PdfReadOnlySource implements ReadOnlySource {
  constructor(
    private fs: DesktopReadFS = require("fs").promises,
    private progress?: (stage: string, detail: string) => void,
    private runtime: PdfRuntime = browserPdfRuntime,
  ) {}

  clearIndexCache() { pdfIndexCache.clear(); }

  supportsDocument(path: string) { return /\.pdf$/i.test(path); }
  documentFormat(path: string) { return this.supportsDocument(path) ? "pdf" : undefined; }
  list(folder: string, recursive: boolean, exclude: string[]) {
    return listDesktopDocuments(this.fs, folder, recursive, exclude, path => this.supportsDocument(path));
  }
  revision(path: string) { return desktopDocumentRevision(this.fs, path); }
  async open(path: string, options?: NotebookCheckOptions): Promise<OpenNotebook> {
    if (!this.supportsDocument(path)) throw new Error("Selected source is not a PDF document.");
    const { bytes, revision } = await readDesktopDocument(this.fs, path, MAX_PDF_BYTES);
    const openedDocument = await this.runtime.open(bytes);
    const document = openedDocument.document;
    if (!Number.isSafeInteger(document.numPages) || document.numPages < 1 || document.numPages > MAX_PAGES) {
      await openedDocument.destroy();
      throw new Error(`PDF must contain between 1 and ${MAX_PAGES} pages.`);
    }
    try {
      const cached = pdfIndexCache.get(path);
      let pages: PageDescriptor[], firstWidth: number, firstHeight: number;
      if (cached?.revision === revision && cached.pages.length === document.numPages) {
        pages = cached.pages.map(page => ({ ...page }));
        firstWidth = cached.width; firstHeight = cached.height;
        pdfIndexCache.delete(path); pdfIndexCache.set(path, cached);
      } else {
        pages = [];
        firstWidth = 0; firstHeight = 0;
        const ids = new Set<string>();
        for (let number = 1; number <= document.numPages; number++) {
          this.progress?.("Reading PDF", `Indexing page ${number} of ${document.numPages}`);
          const page = await document.getPage(number);
          const viewport = page.getViewport({ scale: 1 });
          if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || !Number.isFinite(viewport.height) || viewport.height <= 0 || viewport.width * viewport.height > 1e10)
            throw new Error(`PDF page ${number} has invalid dimensions.`);
          if (number === 1) { firstWidth = Math.ceil(viewport.width); firstHeight = Math.ceil(viewport.height); }
          const id = pageId(page, number);
          if (id.length > PAGE_ID_LIMIT || ids.has(id)) throw new Error("PDF contains ambiguous page identities.");
          ids.add(id);
          pages.push({ id, number, fingerprint: await fingerprint(page, this.runtime) });
          page.cleanup();
        }
        const stored = { revision, pages: pages.map(page => ({ ...page })), width: firstWidth, height: firstHeight };
        pdfIndexCache.delete(path); pdfIndexCache.set(path, stored);
        while (pdfIndexCache.size > 8) pdfIndexCache.delete(pdfIndexCache.keys().next().value!);
      }
      const checked = selection(options, pages);
      const runtime = this.runtime;
      const descriptor = { path, revision, pages, width: firstWidth, height: firstHeight,
        ...(options ? { checkMode: checked.mode, checkedPageIds: checked.checkedPageIds } : {}) };
      let closed = false;
      const requireOpen = () => { if (closed) throw new Error("PDF reader is closed."); };
      return {
        descriptor,
        async render(pageNumber) {
          requireOpen();
          if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > pages.length) throw new Error("Page number is outside this PDF.");
          const page = await document.getPage(pageNumber);
          const unit = page.getViewport({ scale: 1 });
          const { canvas, scale } = canvasFor(unit, MAX_RENDER_PIXELS, runtime);
          const context = canvas.getContext("2d");
          if (!context) throw new Error("PDF page image could not be prepared.");
          try {
            await page.render({ canvas, canvasContext: context, viewport: page.getViewport({ scale }), intent: "display" }).promise;
            return canvas.toDataURL("image/png");
          } finally { canvas.width = 0; canvas.height = 0; page.cleanup(); }
        },
        async readText(pageNumber) {
          requireOpen();
          if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > pages.length) throw new Error("Page number is outside this PDF.");
          const page = await document.getPage(pageNumber);
          try {
            const content = await page.getTextContent({ includeMarkedContent: false });
            return content.items.flatMap((item) => "str" in item ? [item.str + ("hasEOL" in item && item.hasEOL ? "\n" : " ")] : []).join("").slice(0, 512_000).trim();
          } finally { page.cleanup(); }
        },
        close() { if (!closed) { closed = true; void openedDocument.destroy().catch(() => {}); } },
      };
    } catch (error) {
      await openedDocument.destroy();
      throw error;
    }
  }
  async preview(path: string, pageNumber: number) {
    const opened = await this.open(path);
    try { return await opened.render(pageNumber); } finally { opened.close(); }
  }
}

export function createPdfDocumentSourceAdapter(fs?: DesktopReadFS, progress?: (stage: string, detail: string) => void): DocumentSourceAdapter {
  return { id: "pdf", matches: path => /\.pdf$/i.test(path), reader: new PdfReadOnlySource(fs, progress) };
}
