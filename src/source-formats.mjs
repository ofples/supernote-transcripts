// SHA-256 of "embedded-text-v1", used in the existing publication receipts.
export const EMBEDDED_TEXT_RECIPE = "216495d93cf32897580f660a5c0e574ed2db45771dcb7b2cd30766094f24ed3d";

/** The formats users can choose on each platform. */
export function sourceFormat(path, platform = "desktop") {
  if (/\.note$/i.test(path)) return "supernote";
  if (platform !== "desktop") return undefined;
  if (/\.pdf$/i.test(path)) return "pdf";
  if (/\.(?:png|jpe?g|webp)$/i.test(path)) return "image";
  return undefined;
}

/** Keep legacy notebook paths and distinguish a PDF/image from a same-named notebook. */
export function transcriptFilename(relative, format = sourceFormat(relative)) {
  return format === "supernote" ? relative.replace(/\.[^/.]+$/, "") + ".md" : `${relative}.md`;
}

/** Validate a relative document filename independently of installed readers. */
export function isRelativeDocumentPath(path) {
  return typeof path === "string" && !/^[a-z][a-z0-9+.-]*:/i.test(path) &&
    !/[\\\u0000-\u001f]/.test(path) && path.split("/").every(part => part && part !== "." && part !== "..") &&
    /\.[^/.]+$/.test(path);
}
