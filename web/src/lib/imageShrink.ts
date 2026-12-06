/**
 * Client-side image shrinking for prompt attachments.
 *
 * Resizes an uploaded image so its longest side fits within the target dimension
 * (default 1344 px, the LLM input limit), preserving aspect ratio, and re-encodes
 * it as JPEG (photos) or PNG (lossless graphics). HEIC/HEIF sources are decoded
 * first via `heic2any` because browsers cannot render them in `<img>`/canvas.
 *
 * All processing happens in the browser; nothing is uploaded until the user sends
 * the message.
 */

export type ShrinkFormat = "jpeg" | "png" | "webp";

export interface ShrinkOptions {
  /** Longest side of the output, in pixels. Defaults to 1344. */
  maxDimension?: number;
  /** Encode quality for lossy formats (0-100). Defaults to 85. */
  quality?: number;
  /** Force an output format; by default it is inferred from the source type. */
  format?: ShrinkFormat;
}

export interface ShrunkImage {
  /** Encoded image bytes ready to upload. */
  blob: Blob;
  /** MIME type of `blob`. */
  mimeType: string;
  /** Output pixel dimensions (the resolution sent to the model). */
  width: number;
  /** Output pixel dimensions (the resolution sent to the model). */
  height: number;
  /** Output filename with the correct extension. */
  name: string;
}

const DEFAULT_MAX_DIMENSION = 1344;
const DEFAULT_QUALITY = 85;

const HEIC_TYPES = new Set([
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
]);
const HEIC_EXTENSIONS = new Set(["heic", "heif"]);

function extensionOf(name: string): string {
  return name.includes(".") ? (name.split(".").pop() ?? "").toLowerCase() : "";
}

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, "") || "image";
}

function isHeic(file: File): boolean {
  const mime = file.type.toLowerCase().split(";")[0].trim();
  return HEIC_TYPES.has(mime) || HEIC_EXTENSIONS.has(extensionOf(file.name));
}

/**
 * Graphics (screenshots, diagrams, text) compress better as lossless PNG, while
 * photographs should become JPEG. We keep PNG/WebP lossless sources as PNG and
 * push everything else to JPEG.
 */
function inferFormat(file: File): ShrinkFormat {
  const mime = file.type.toLowerCase().split(";")[0].trim();
  const ext = extensionOf(file.name);
  if (mime === "image/png" || ext === "png") return "png";
  return "jpeg";
}

async function decodeHeic(file: File): Promise<Blob> {
  const module = await import("heic2any");
  const convert = (module.default ?? module) as (options: {
    blob: Blob;
    toType?: string;
    quality?: number;
  }) => Promise<Blob | Blob[]>;
  const result = await convert({ blob: file, toType: "image/jpeg", quality: 0.92 });
  const blob = Array.isArray(result) ? result[0] : result;
  if (!blob) throw new Error("HEIC image could not be decoded");
  return blob;
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Image could not be decoded by this browser"));
    };
    image.src = url;
  });
}

function scaleToFit(width: number, height: number, maxDimension: number) {
  const longest = Math.max(width, height);
  if (longest <= maxDimension) return { width, height };
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function encode(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Image could not be encoded"))),
      mimeType,
      quality / 100,
    );
  });
}

/**
 * Shrinks `file` to fit within `maxDimension` and re-encodes it. Throws if the
 * source cannot be decoded; callers should fall back to the original upload.
 */
export async function shrinkImage(file: File, options: ShrinkOptions = {}): Promise<ShrunkImage> {
  const maxDimension = options.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const quality = options.quality ?? DEFAULT_QUALITY;
  const format = options.format ?? inferFormat(file);

  const source = isHeic(file) ? await decodeHeic(file) : file;
  const image = await loadImage(source);
  const { width, height } = scaleToFit(image.naturalWidth, image.naturalHeight, maxDimension);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser does not support image processing");

  if (format === "jpeg") {
    // JPEG has no alpha; paint an opaque background to avoid black transparent areas.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);

  const mimeType = `image/${format}`;
  const blob = await encode(canvas, mimeType, quality);
  const extension = format === "jpeg" ? "jpg" : format;
  return {
    blob,
    mimeType,
    width,
    height,
    name: `${baseName(file.name)}.${extension}`,
  };
}
