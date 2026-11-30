declare module "pdfjs-worker-source" {
  const source: string;
  export default source;
}

declare module "pdfjs-dist/build/pdf.mjs" {
  import type { PDFDocumentProxy } from "pdfjs-dist";
  export const getDocument: (options: Record<string, unknown>) => { promise: Promise<PDFDocumentProxy>; destroy(): Promise<void> };
  export const GlobalWorkerOptions: { workerSrc: string };
}
