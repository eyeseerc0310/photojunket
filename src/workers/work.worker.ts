/// <reference lib="webworker" />
// Background work that would otherwise freeze the interface:
// thumbnails + EXIF on import, JPEG/PNG/WebP encoding and zipping on export.
import exifr from 'exifr';
import { zipSync } from 'fflate';
import { insertExif } from '../export/exif';

type Msg =
  | { id: number; op: 'thumb'; blob?: Blob; bitmap?: ImageBitmap; long: number; exif: boolean }
  | { id: number; op: 'encode'; w: number; h: number; data: Uint8ClampedArray; type: string; quality: number; p3: boolean; exif?: Uint8Array | null }
  | { id: number; op: 'zip'; files: { name: string; data: Uint8Array }[] };

const post = (m: any, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);

async function readExif(blob: Blob) {
  try {
    const e: any = await exifr.parse(blob, { tiff: true, exif: true, gps: false, interop: false, ifd1: false, translateValues: false, reviveValues: true });
    if (!e) return {};
    const taken = e.DateTimeOriginal instanceof Date ? e.DateTimeOriginal.getTime() : e.CreateDate instanceof Date ? e.CreateDate.getTime() : undefined;
    return {
      make: e.Make?.trim(), model: e.Model?.trim(), lens: (e.LensModel || e.LensMake || '').trim() || undefined,
      focal: e.FocalLength, focal35: e.FocalLengthIn35mmFormat, aperture: e.FNumber, shutter: e.ExposureTime,
      iso: e.ISO ?? e.ISOSpeedRatings, taken, orientation: e.Orientation,
    };
  } catch { return {}; }
}

self.onmessage = async (ev: MessageEvent<Msg>) => {
  const m = ev.data;
  try {
    if (m.op === 'thumb') {
      const bmp = m.bitmap ?? (await createImageBitmap(m.blob!, { imageOrientation: 'from-image' } as any));
      const s = Math.min(1, m.long / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
      // two-step downscale for a cleaner thumbnail
      let srcImg: CanvasImageSource = bmp, sw = bmp.width, sh = bmp.height;
      while (sw / 2 > w * 1.5) {
        const c = new OffscreenCanvas(Math.round(sw / 2), Math.round(sh / 2));
        const cx = c.getContext('2d')!;
        cx.imageSmoothingQuality = 'high';
        cx.drawImage(srcImg, 0, 0, c.width, c.height);
        srcImg = c; sw = c.width; sh = c.height;
      }
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(srcImg, 0, 0, w, h);
      const thumb = await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
      const exif = m.exif && m.blob ? await readExif(m.blob) : {};
      post({ id: m.id, ok: true, thumb, w: bmp.width, h: bmp.height, exif });
      bmp.close();
    } else if (m.op === 'encode') {
      const c = new OffscreenCanvas(m.w, m.h);
      const ctx = c.getContext('2d', { colorSpace: m.p3 ? 'display-p3' : 'srgb' } as any) as OffscreenCanvasRenderingContext2D;
      const img = new ImageData(m.data as any, m.w, m.h, { colorSpace: m.p3 ? 'display-p3' : 'srgb' } as any);
      ctx.putImageData(img, 0, 0);
      let blob = await c.convertToBlob({ type: m.type, quality: m.quality });
      if (blob.type !== m.type) {
        // this browser can't write that format (e.g. WebP in Safari): fall back to JPEG
        blob = await c.convertToBlob({ type: 'image/jpeg', quality: m.quality });
      }
      if (m.exif && blob.type === 'image/jpeg') blob = insertExif(new Uint8Array(await blob.arrayBuffer()), m.exif);
      post({ id: m.id, ok: true, blob });
    } else if (m.op === 'zip') {
      const files: Record<string, [Uint8Array, { level: 0 }]> = {};
      for (const f of m.files) files[f.name] = [f.data, { level: 0 }];
      const out = zipSync(files);
      post({ id: m.id, ok: true, blob: new Blob([out as any], { type: 'application/zip' }) });
    }
  } catch (e: any) {
    post({ id: (m as any).id, ok: false, error: String(e?.message || e) });
  }
};
