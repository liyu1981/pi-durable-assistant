# Image Shrink Plan

## Goal
When a user uploads an image, shrink it to a smaller size before sending it to the backend as part of a prompt. This reduces bandwidth, storage, and processing cost.

## Frontend Technique
Use **[squoosh](https://squoosh.app/)** (via `squoosh` npm package or WebAssembly build) to resize and compress images in the browser before upload.

### Implementation Steps
1. **Add dependency**
   ```bash
   pnpm add @squoosh/lib   # or @squoosh/cli if preferred
   ```
2. **Create an image processing utility**
   - Accept a `File` or `Blob` from the file input.
   - Use Squoosh's `resize` and `quantize` operations to produce a smaller `Blob`.
   - Optionally set target dimensions, quality, or format (WebP/AVIF).
3. **Upload the compressed blob**
   - Send the resulting `Blob` (or its `ArrayBuffer`) to the backend via the existing upload endpoint.
   - Preserve the original filename or append a suffix to indicate it's compressed.
4. **Fallback**
   - If Squoosh fails (e.g., unsupported format), upload the original file and log a warning.

## UI Considerations
- Show a preview of the original and compressed sizes.
- Provide a slider or preset choices (e.g., "Small", "Medium", "Large") for quality/resolution.
- Display the estimated reduction in KB/MB.

## Backend (no code change needed)
- The backend already accepts image prompts as `multipart/form-data` or `blob`; no schema change required.
- Optionally, validate that the received image meets size expectations and reject oversized payloads with a helpful error.

## Security & Privacy
- All processing happens in the browser; no image data leaves the client unless explicitly uploaded.
- Ensure the upload endpoint validates MIME type and maximum file size server-side as a defense-in-depth measure.

## Open Questions (decisions)
- **Supported formats:** JPEG, PNG, WebP, AVIF, HEIC (HEIC converted to JPEG/PNG before resampling). Decision: all five are supported out‑of‑the‑box.
- **Target maximum dimension for LLM input:** 1344 px (square resize, aspect‑ratio preserved). Decision: set as the universal limit.
- **Quality presets:** Small (640 px / 70 % JPEG), Medium (1024 px / 80 % JPEG), Large (1344 px / 85 % JPEG, default). Decision: configurable via Settings page with these three presets.
- **Large‑file handling:** Originals larger than the target dimension are down‑sampled to 1344 px (preserving aspect ratio) before compression. Decision: always resample to the target dimension.
- **Target maximum dimension for LLM input:** 1344 px (square resize preserving aspect ratio).

## Settings page
Practical default configuration for the image resize flow:
- **Target maximum dimension:** 1344 px (square resize, aspect‑ratio preserved).
- **Default output format:** JPEG for photographs (quality 85 %), PNG for graphics/screenshots (lossless).
- **Quality presets:**
  - *Small*: 640 px wide, 70 % JPEG quality.
  - *Medium*: 1024 px wide, 80 % JPEG quality.
  - *Large*: 1344 px wide, 85 % JPEG quality (default).
- **Format priority:** JPEG → WebP → HEIC (converted to JPEG/PNG) → AVIF → PNG (fallback).
- **HEIC handling:** Uploaded HEIC files are automatically converted to JPEG (photographs) or PNG (graphics) before resampling to the target dimension.
- **Enable/Disable resize toggle** in the UI settings page; when disabled the original file is uploaded unchanged.
- **User‑overridable settings** stored in localStorage per‑session, with a “Reset to defaults” button.
- The settings page UI should expose sliders or dropdowns for these options and persist the choices across reloads.

## Next Steps
1. Prototype the squoosh utility in a small React component.
2. Add UI controls and integrate with the existing file‑upload flow.
3. Run integration tests to verify the compressed blob reaches the backend correctly.
4. Update documentation (this file) and the ARCHITECTURE.md if needed.