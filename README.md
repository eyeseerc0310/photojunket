# Photojunket

A private photo editor that runs in your browser on a computer, iPad or phone, and works offline. Your photos stay on your device and are never uploaded.

**Open it:** https://eyeseerc0310.github.io/photojunket/. To install it, use *Add to Home Screen* on iPhone/iPad or *Install app* in Chrome/Edge.

## What it does
- **Import:** JPEG, PNG, HEIC and RAW (Fujifilm RAF, Canon, Nikon, Sony, DNG and more) by drag-and-drop, the file picker, or multi-select from your photo library.
- **Library:** shoots grouped by import, a thumbnail size slider, 1–5 stars, Pick/Reject, filters and sorting, an info panel with camera details, multi-select, and full-screen culling.
- **Edit (non-destructive):**
  - Light, Colour (white balance presets and eyedropper), the colour mixer (HSL) with on-photo adjust, tone curve, colour grading wheels, and Detail & effects.
  - Crop & straighten, perspective with Auto.
  - Masks: brush, linear and radial gradients, and on-device Subject/Sky/People.
  - Retouch: heal and clone.
  - Looks, your own presets, and .cube LUTs.
  - Auto-enhance and Match look.
  - Unlimited undo, History, and Snapshots.
- **Compare:** hold the photo (or press `\`) to see the original, a before/after split, or side by side with the original, a snapshot or another photo.
- **Batch:** copy and paste settings (choosing which parts), apply looks to many photos, edit a selection together (sync), and batch export.
- **Export:** presets for Instagram, Web, Full quality and Custom (JPEG/PNG/WebP, size, quality, sharpening, sRGB/Display P3, metadata). It can also make before/after images, and saves as a zip or one file at a time. On phones it uses the share sheet.

Press `?` in the app to see the keyboard shortcuts.

## How it works
- Vite + TypeScript, with no UI framework. Editing runs on the GPU with WebGL2 in 16-bit float.
  - While you drag a slider, it renders only the visible part of the photo at screen resolution.
  - When you let go, and on export, it renders at full quality.
- Each photo's edit is a small JSON list of settings. Originals are kept untouched in the Origin Private File System, falling back to IndexedDB.
- Decoding, AI masks, encoding and zipping run in Web Workers. A service worker (Workbox) caches the app for offline use. The AI models are downloaded the first time you use a smart mask, then kept for offline use.

## Develop
```bash
npm install
npm run dev
```
`npm run build` writes the site to `dist/`. Every push to `main` is built and published to the `gh-pages` branch (served by GitHub Pages) by `.github/workflows/deploy.yml`.

## Credits
- LibRaw (LGPL 2.1 / CDDL), via LibRaw-Wasm (ISC)
- libheif / libde265 (LGPL 3.0), via heic-to
- MediaPipe Tasks Vision and its models (Apache 2.0)
- Lucide icons (ISC), fflate (MIT), exifr (MIT)

The full list is in the app under Settings → About.
