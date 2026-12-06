import { DesktopReadOnlySource, desktopDocumentRevision, listDesktopDocuments } from "../desktop-reader";
import type { FileInputExtension } from "../extension-api";
import { ImageReadOnlySource } from "../image-reader";
import { AndroidReadOnlySource } from "../reader";

interface BuiltinInputHost {
  androidFileSystem(): ConstructorParameters<typeof AndroidReadOnlySource>[0] | undefined;
  isActiveRun(): boolean;
  isDisposed(): boolean;
}

export function createBuiltinInputs(host: BuiltinInputHost) {
  let pdfModule: Promise<typeof import("../pdf-reader")> | undefined;
  let pdfReader: import("../pdf-reader").PdfReadOnlySource | undefined;

  const supernote: FileInputExtension = {
    id: "supernote",
    version: "snt-0.7.1-native-1",
    name: "Supernote notebooks",
    kind: "input",
    extensions: [".note"],
    platforms: ["desktop", "nomad"],
    preview: "image",
    createReader(context) {
      if (context.platform === "desktop") {
        return new DesktopReadOnlySource(require("fs").promises, context.reportProgress);
      }
      const fs = host.androidFileSystem();
      if (!fs?.stat || !fs.readdir || !fs.getUri) {
        throw Error("This Obsidian version has no compatible Android file interface.");
      }
      return new AndroidReadOnlySource(fs, context.reportProgress);
    },
  };

  const pdf: FileInputExtension = {
    id: "pdf",
    version: "1",
    name: "PDF documents",
    kind: "input",
    extensions: [".pdf"],
    platforms: ["desktop"],
    preview: "image",
    content: "mixed",
    createReader(context) {
      const fs = require("fs").promises;
      return {
        list: (folder, recursive, exclude) =>
          listDesktopDocuments(fs, folder, recursive, exclude, path => /\.pdf$/i.test(path)),
        revision: path => desktopDocumentRevision(fs, path),
        async open(path, options) {
          const { PdfReadOnlySource } = await (pdfModule ??= import("../pdf-reader"));
          if (host.isDisposed()) throw Error("The plugin was closed while opening this PDF.");
          const reader = pdfReader ??= new PdfReadOnlySource(fs, (stage, detail) => {
            if (!host.isDisposed() && host.isActiveRun()) context.reportProgress(stage, detail);
          });
          return reader.open(path, options);
        },
      };
    },
  };

  const image: FileInputExtension = {
    id: "image",
    version: "1",
    name: "Images",
    kind: "input",
    extensions: [".png", ".jpg", ".jpeg", ".webp"],
    platforms: ["desktop"],
    preview: "image",
    createReader: () => new ImageReadOnlySource(require("fs").promises),
  };

  return {
    definitions: [supernote, pdf, image],
    dispose() {
      pdfReader?.clearIndexCache();
      pdfReader = undefined;
      void pdfModule?.then(module => module.disposePdfRuntime()).catch(() => {});
    },
  };
}
