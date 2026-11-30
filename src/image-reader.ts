import { desktopDocumentRevision, listDesktopDocuments, normalizeDesktopSource, readDesktopDocument, type DesktopReadFS } from "./desktop-reader";
import { sourceFormat } from "./source-formats.mjs";
import type { ReadOnlySource } from "./types";

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_SOURCE_PIXELS = 50_000_000;
const MAX_RENDER_EDGE = 2200;
const isImage = (path: string) => sourceFormat(path) === "image";

export function imageInfo(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = (offset: number, expected: string) =>
    [...expected].every((ch, index) => bytes[offset + index] === ch.charCodeAt(0));
  const little24 = (offset: number) => bytes[offset] + 256 * bytes[offset + 1] + 65536 * bytes[offset + 2];
  if (bytes.length >= 33 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(8) === 13 && signature(12, "IHDR")) {
    return { mime: "image/png", width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let offset = 2; offset + 3 < bytes.length;) {
      if (bytes[offset++] !== 0xff) break;
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
      const size = view.getUint16(offset);
      if (size < 2 || offset + size > bytes.length) break;
      if (size >= 8 && [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker))
        return { mime: "image/jpeg", width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
      offset += size;
    }
  }
  if (bytes.length >= 30 && signature(0, "RIFF") && signature(8, "WEBP")) {
    if (signature(12, "VP8X") && !(bytes[20] & 2))
      return { mime: "image/webp", width: 1 + little24(24), height: 1 + little24(27) };
    if (signature(12, "VP8 ") && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a)
      return { mime: "image/webp", width: view.getUint16(26,true) & 0x3fff, height: view.getUint16(28,true) & 0x3fff };
    if (signature(12, "VP8L") && bytes[20] === 0x2f) {
      const dimensions = view.getUint32(21,true);
      return { mime: "image/webp", width: 1 + (dimensions & 0x3fff), height: 1 + (dimensions >>> 14 & 0x3fff) };
    }
  }
  throw Error("The image is damaged or unsupported. Choose a PNG, JPEG, or still WebP.");
}

export class ImageReadOnlySource implements ReadOnlySource {
  constructor(private readonly fs: DesktopReadFS = require("fs").promises) {}

  list(folder: string, recursive: boolean, exclude: string[]) {
    return listDesktopDocuments(this.fs, folder, recursive, exclude, isImage);
  }

  revision(path: string) {
    return desktopDocumentRevision(this.fs, path);
  }

  async open(input: string) {
    const path = normalizeDesktopSource(input);
    if (!isImage(path)) throw Error("Choose a PNG, JPEG, or WebP image.");
    const { bytes, revision } = await readDesktopDocument(this.fs, path, MAX_BYTES);
    const { mime, width, height } = imageInfo(bytes);
    if (width < 1 || height < 1 || width * height > MAX_SOURCE_PIXELS)
      throw Error("The image is too large to open safely. Reduce its size and retry.");
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    let source: Blob | undefined = new Blob([bytes], {type:mime});
    return {
      descriptor: { path, revision, width, height, pages:[{id:"image:1",number:1,fingerprint}] },
      render: async (pageNumber: number): Promise<string> => {
        if (pageNumber !== 1 || !source) throw Error("This image page is unavailable.");
        if (await this.revision(path) !== revision) throw Error("Image changed before rendering. Update again.");
        const bitmap = await createImageBitmap(source);
        try {
          if (bitmap.width * bitmap.height > MAX_SOURCE_PIXELS) throw Error("The decoded image is too large.");
          const scale = Math.min(1, MAX_RENDER_EDGE / Math.max(bitmap.width, bitmap.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(bitmap.width * scale));
          canvas.height = Math.max(1, Math.round(bitmap.height * scale));
          try {
            const context = canvas.getContext("2d", {alpha:false});
            if (!context) throw Error("Image rendering is unavailable in this Obsidian window.");
            context.fillStyle = "white";
            context.fillRect(0,0,canvas.width,canvas.height);
            context.drawImage(bitmap,0,0,canvas.width,canvas.height);
            if (await this.revision(path) !== revision) throw Error("Image changed while rendering. Update again.");
            return canvas.toDataURL("image/jpeg",0.92);
          } finally { canvas.width = canvas.height = 0; }
        } finally { bitmap.close(); }
      },
      close: () => { source = undefined; },
    };
  }
}
