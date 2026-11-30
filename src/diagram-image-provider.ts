import type { DiagramImageProvider } from "./diagrams";

export interface ImageEditRequestResponse { status: number; json(): Promise<unknown>; }
export type ImageEditRequest = (url: string, options: { method: "POST"; headers: Record<string, string>; body: FormData }) => Promise<ImageEditRequestResponse>;

function fromBase64(value: string): Uint8Array {
  if (value.length > 28_000_000) throw new Error("Generated diagram exceeds the 20 MB size limit.");
  const binary = atob(value);
  if (binary.length > 20 * 1024 * 1024) throw new Error("Generated diagram exceeds the 20 MB size limit.");
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
function isPng(bytes: Uint8Array) {
  return bytes.length >= 33 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
}
function dataUrlParts(dataUrl: string) {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
  if (!match) throw new Error("Diagram crop must be a base64 PNG, JPEG, or WebP image.");
  return { mime: `image/${match[1].toLowerCase()}`, bytes: fromBase64(match[2]) };
}

/** OpenAI image-edit adapter. The API key is only held by this adapter and never serialized. */
export function createOpenAIImageProvider(input: { requestUrl: ImageEditRequest; apiKey: string; endpoint?: string }): DiagramImageProvider {
  if (!input.apiKey.trim()) throw new Error("An OpenAI API key is required for diagram generation.");
  return {
    async generate({ cropDataUrl, prompt, model, options = {} }) {
      const crop = dataUrlParts(cropDataUrl);
      const form = new FormData();
      form.set("model", model);
      form.set("prompt", prompt);
      form.set("image", new Blob([crop.bytes], { type: crop.mime }), `diagram-crop.${crop.mime.split("/")[1]}`);
      form.set("output_format", "png");
      const quality = options.quality;
      if (["low", "medium", "high", "xhigh", "max", "auto"].includes(String(quality))) form.set("quality", String(quality));
      const size = options.size;
      if (typeof size === "string" && /^(auto|\d{2,5}x\d{2,5})$/.test(size)) form.set("size", size);
      const response = await input.requestUrl(input.endpoint ?? "https://api.openai.com/v1/images/edits", {
        method: "POST", headers: { Authorization: `Bearer ${input.apiKey}` }, body: form,
      });
      if (response.status < 200 || response.status >= 300) throw new Error(`Image provider request failed (HTTP ${response.status}).`);
      const payload = await response.json() as { data?: Array<{ b64_json?: unknown; output_format?: unknown }> };
      const image = payload?.data?.[0];
      if (typeof image?.b64_json !== "string") throw new Error("Image provider returned no image data.");
      const bytes = fromBase64(image.b64_json);
      if (!isPng(bytes)) throw new Error("Image provider output is not a valid PNG.");
      return { bytes, mime: "image/png" as const };
    },
  };
}
