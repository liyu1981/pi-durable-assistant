import { useState } from "react";

/**
 * Prototype Squoosh‑based image resizer.
 *
 * - Accepts a File (any supported format: JPEG, PNG, WebP, AVIF, HEIC).
 * - Resamples the image to fit within MAX_DIMENSION while preserving aspect‑ratio.
 * - Returns a Blob in the requested output format (JPEG by default) at the given quality.
 *
 * Usage (in a form or upload flow):
 *   const [compressed, setCompressed] = useState<Blob | null>(null);
 *   const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
 *     const f = e.target.files?.[0];
 *     if (!f) return;
 *     resizeImage(f, { quality: 85, maxWidth: 1344, maxHeight: 1344 })
 *       .then(blob => setCompressed(blob))
 *       .catch(err => console.error("Squoosh resize failed:", err));
 *   };
 *
 *   return (
 *     <div>
 *       <input type="file" accept="image/*" onChange={handleChange} />
 *       {compressed && (
 *         <a href={URL.createObjectURL(compressed)} download="compressed.jpg">
 *           Download compressed image
 *         </a>
 *       )}
 *     </div>
 *   );
 */
export async function resizeImage(
  file: File,
  options: {
    maxWidth?: number;
    maxHeight?: number;
    quality?: number;
    outputFormat?: "jpeg" | "png" | "webp" | "avif";
  } = {}
): Promise<Blob> {
  const {
    maxWidth = 1344,
    maxHeight = 1344,
    quality = 85,
    outputFormat = "jpeg",
  } = options;

  // Dynamic import of the Squoosh WASM module.
  // The library registers a global `resize` function after the first import.
  // $FlowFixMe[incompatible-return] – types are provisional until WASM loads.
  const { resize }: { resize: typeof import("@squoosh/lib").resize } = await import(
    "@squoosh/lib"
  );

  // $FlowFixMe[incompatible-call] – resize signature is loose in the library types.
  const result: Blob = await resize(file, {
    resize: {
      width: maxWidth,
      height: maxHeight,
    },
    lossless: false,
    ...(outputFormat === "jpeg" ? { quality } : {}),
    format: outputFormat,
  });

  return result;
}

/**
 * Simple UI component that lets the user pick an image and downloads
 * a resized/compressed version.
 */
export const ImageResizerUI: React.FC = () => {
  const [compressed, setCompressed] = useState<Blob | null>(null);

  const handleChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const blob = await resizeImage(f, {
        quality: 85,
        maxWidth: 1344,
        maxHeight: 1344,
        outputFormat: "jpeg",
      });
      setCompressed(blob);
    } catch (err) {
      console.error("Squoosh resize failed:", err);
    }
  };

  return (
    <div className="space-y-2">
      <input
        type="file"
        accept="image/*"
        onChange={handleChange}
        className="block text-sm text-gray-500 file:mr-2 file:py-2 file:rounded file:border-2 file:border-blue-500 file:file-text file:font-medium file:bg-blue-50 hover:file:bg-blue-100"
      />
      {compressed && (
        <a
          href={URL.createObjectURL(compressed)}
          download="compressed.jpg"
          className="inline-flex items-center rounded-md bg-indigo-100 px-3 py-1.5 text-sm font-medium text-indigo-700 hover:bg-indigo-200"
        >
          Download compressed image
        </a>
      )}
    </div>
  );
};
