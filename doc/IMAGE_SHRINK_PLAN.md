# Image Shrink Plan

## Goal
When a user uploads an image, shrink it to a smaller size before sending it to the backend as part of a prompt. This reduces bandwidth, storage, and processing (token) cost. All processing happens in the browser; nothing is uploaded until the user sends the message.

## Frontend technique (implemented)
Resize and re-encode in the browser using the **`@jsquash/*` WASM codecs** — the maintained, browser-ready fork of Google Squoosh's codecs. jsquash modules locate their `.wasm` via `import.meta.url`, so Vite emits the assets and rewrites the URLs automatically; each codec is a dynamic `import()` and therefore code-split.

> **Why not `@squoosh/lib`?** That package is a Node library (loads WASM with `fs.readFile`, needs `os.cpus`, and crashes at import on `globalThis.navigator`). Its exports are `ImagePool`/`encoders`/`preprocessors`/`rotate` — there is no `resize`. It was never usable in a browser bundle. `@jsquash/*` is the correct Squoosh-derived choice.

### Pipeline — `web/src/lib/imageShrink.ts`
`shrinkImage(file, { maxDimension, quality, format })` runs:

1. **HEIC/HEIF** (optional first step): decoded via `heic2any` to JPEG because browsers cannot decode HEIC in `<img>`/canvas.
2. **Decode** to `ImageData`:
   - `@jsquash/jpeg` (mozjpeg decoder) for JPEG,
   - `@jsquash/png` (oxipng decoder) for PNG,
   - `@jsquash/webp` (libwebp decoder) for WebP,
   - canvas decode for AVIF (and the HEIC-converted JPEG).
3. **Resize** with `@jsquash/resize` (lanczos3); longest side clamped to `maxDimension`, aspect ratio preserved.
4. **Encode**:
   - `@jsquash/jpeg` (mozjpeg, quality as given) for photos,
   - `@jsquash/png` (oxipng, lossless) for PNG/WebP sources (graphics, screenshots, text),
   - `@jsquash/webp` when a WebP output is requested.

It returns `{ blob, mimeType, width, height, name }`, where `width/height` are the actual resolution sent to the model.

## UI (implemented)
The control lives inline in the composer's attachment row (`web/src/components/ImageShrinkControl.tsx`):

- **Shrink images** switch — when off, the original file is uploaded unchanged (HEIC is still converted so it is readable).
- **Preset selector** — Small / Medium / Large; disabled when shrinking is off.
- A tooltip summarizes the active preset (`resized to Npx, quality Q%` / `upload at original size`).
- Settings persist across reloads via the `shrinkSettingsAtom` (`atomWithStorage`, key `pi.imageShrink`).

Each user-message image also shows a caption under it with the resolution, byte size, and format **actually sent to the backend** (rendered in `ChatThread.tsx`).

### Quality presets
| Preset | Longest side | JPEG quality |
| --- | --- | --- |
| Small | 640 px | 70 |
| Medium | 1024 px | 80 |
| **Large (default)** | **1344 px** | **85** |

## Backend
- No schema change: the backend already accepts image attachments (`internal/attachments`, base64 `data`) and serves them back through `GET /api/conversations/{id}/images/{entry}/{index}`.
- The stored/served bytes are exactly what was sent to the model, so the caption under each image is accurate.

## Security & Privacy
- Processing is entirely client-side.
- The upload endpoint still validates MIME type and maximum size server-side as defense-in-depth.

## Decisions
- **Supported input formats:** JPEG, PNG, WebP, AVIF, HEIC/HEIF (HEIC converted first). GIF is passed through untouched (animation) under a size cap.
- **Target dimension:** 1344 px longest side, aspect-ratio preserved; selectable via the presets above.
- **Output format:** JPEG for photos, PNG (lossless) for PNG/WebP/graphics; WebP available via options.
- **Large files:** always down-sampled to the preset's longest side before compression.
- **Codecs:** `@jsquash/jpeg`, `@jsquash/png`, `@jsquash/webp`, `@jsquash/resize`, plus `heic2any` for HEIC.

## Notes / future options
- AVIF decode uses the browser (canvas) rather than a jsquash AVIF decoder, to avoid shipping another large WASM module; revisit if AVIF uploads become common.
- The preset selector currently lives in the composer. It can be mirrored on a dedicated Settings page if more options are added (format override, per-conversation override, "reset to defaults").

## Verification
- `pnpm check` (Go tests, `go build`, web typecheck, Biome, `vite build`) passes.
- End-to-end browser check (headless Chromium against the Vite build): a 200×120 PNG shrank to a 64×38 JPEG (valid `FF D8 FF` magic) and a 100×60 PNG with correct quality, exercising decode → lanczos3 resize → mozjpeg/oxipng encode.
