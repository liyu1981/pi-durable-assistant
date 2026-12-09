/**
 * Client-side image shrinking for prompt attachments, powered by the `@jsquash/*`
 * WASM codecs (the maintained, browser-ready fork of Squoosh's codecs).
 *
 * Pipeline: decode (mozjpeg/oxipng/libwebp, or canvas for AVIF/HEIC) -> WASM
 * resize (lanczos3) -> WASM encode (mozjpeg, oxipng or libwebp). The longest side is
 * clamped to the LLM input limit (default 1344 px) while preserving aspect ratio.
 * HEIC/HEIF sources are decoded first via `heic2any`.
 *
 * Everything runs in the browser; nothing is uploaded until the user sends.
 */

export type ShrinkFormat = "jpeg" | "png" | "webp";

/** Named quality presets surfaced in the settings UI. */
export type ShrinkPreset = "small" | "medium" | "large";

/** Resolved dimensions and quality for each preset. */
export const SHRINK_PRESETS: Record<
  ShrinkPreset,
  { label: string; maxDimension: number; quality: number }
> = {
  small: { label: "Small", maxDimension: 640, quality: 70 },
  medium: { label: "Medium", maxDimension: 1024, quality: 80 },
  large: { label: "Large", maxDimension: 1344, quality: 85 },
};

/** Default preset: the smallest quality preset. */
export const DEFAULT_PRESET: ShrinkPreset = "small";

export interface ShrinkSettings {
  /** Whether uploads are shrunk at all; when false the original file is sent. */
  enabled: boolean;
  /** Active quality preset. */
  preset: ShrinkPreset;
}

export const DEFAULT_SHRINK_SETTINGS: ShrinkSettings = {
  enabled: true,
  preset: DEFAULT_PRESET,
};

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

function mimeOf(file: Blob): string {
  return (file.type || "").toLowerCase().split(";")[0].trim();
}

function extensionOf(name: string): string {
  return name.includes(".") ? (name.split(".").pop() ?? "").toLowerCase() : "";
}

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, "") || "image";
}

function isHeic(file: File): boolean {
  return HEIC_TYPES.has(mimeOf(file)) || HEIC_EXTENSIONS.has(extensionOf(file.name));
}

/**
 * Graphics (PNG screenshots, diagrams, text) stay lossless PNG; everything else
 * becomes mozjpeg-encoded JPEG for a smaller prompt payload.
 */
function inferFormat(file: File): ShrinkFormat {
  const mime = mimeOf(file);
  const ext = extensionOf(file.name);
  if (mime === "image/png" || ext === "png" || mime === "image/webp" || ext === "webp")
    return "png";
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

/** Canvas decode for formats without a jsquash decoder we want to ship (AVIF, HEIC). */
function canvasToImageData(image: HTMLImageElement): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser does not support image processing");
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Decode the source into ImageData using the codec matching its format. JPEG,
 * PNG and WebP go through the WASM decoders; anything else (AVIF, HEIC after
 * conversion) falls back to the browser image decoder.
 */
async function decodeToImageData(file: Blob): Promise<ImageData> {
  const mime = mimeOf(file);
  const named = file instanceof File ? file : null;
  const ext = named ? extensionOf(named.name) : "";
  const buffer = await file.arrayBuffer();

  if (mime === "image/jpeg" || ext === "jpg" || ext === "jpeg") {
    const { decode } = await import("@jsquash/jpeg");
    return decode(buffer);
  }
  if (mime === "image/png" || ext === "png") {
    const { decode } = await import("@jsquash/png");
    return decode(buffer);
  }
  if (mime === "image/webp" || ext === "webp") {
    const { decode } = await import("@jsquash/webp");
    return decode(buffer);
  }
  // AVIF, HEIC (already converted to JPEG bytes above) or anything else.
  const image = await loadImage(file);
  return canvasToImageData(image);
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

async function encodeImage(
  data: ImageData,
  format: ShrinkFormat,
  quality: number,
): Promise<ArrayBuffer> {
  if (format === "png") {
    const { encode } = await import("@jsquash/png");
    return encode(data);
  }
  if (format === "webp") {
    const { encode } = await import("@jsquash/webp");
    return encode(data, { quality });
  }
  const { encode } = await import("@jsquash/jpeg");
  return encode(data, { quality });
}

/**
 * Shrinks `file` to fit within `maxDimension` and re-encodes it with the jsquash
 * WASM codecs. Throws if the source cannot be processed; callers may fall back.
 */
export async function shrinkImage(file: File, options: ShrinkOptions = {}): Promise<ShrunkImage> {
  const maxDimension = options.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const quality = options.quality ?? DEFAULT_QUALITY;
  const format = options.format ?? inferFormat(file);

  // HEIC/HEIF must be converted to a browser-decodable format first.
  const source = isHeic(file) ? await decodeHeic(file) : file;

  const decoded = await decodeToImageData(source);
  const { width, height } = scaleToFit(decoded.width, decoded.height, maxDimension);

  const { default: resize } = await import("@jsquash/resize");
  const resized = await resize(decoded, {
    width,
    height,
    method: "lanczos3",
    fitMethod: "stretch",
  });

  const encoded = await encodeImage(resized, format, quality);
  const mimeType = `image/${format}`;
  const extension = format === "jpeg" ? "jpg" : format;
  return {
    blob: new Blob([encoded], { type: mimeType }),
    mimeType,
    width,
    height,
    name: `${baseName(file.name)}.${extension}`,
  };
}
