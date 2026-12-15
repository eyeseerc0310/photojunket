// Small live renders of a photo (look previews, mask thumbnails, library thumbnails after editing).
import type { Renderer, Source } from '../gl/renderer';
import type { Params } from '../gl/params';
import type { Geo } from '../edit/math';
import { frameSize } from '../edit/math';

/** Render into an 8-bit offscreen target and return RGBA rows, top first. */
export function renderSmall(r: Renderer, src: Source, p: Params, geo: Geo, w: number, h: number, cover = true): ImageData {
  const fs = frameSize(src.w, src.h, geo.rot90);
  const ow = geo.crop.w * fs.w, oh = geo.crop.h * fs.h;
  const k = cover ? Math.max(w / ow, h / oh) : Math.min(w / ow, h / oh);
  const vw = ow * k, vh = oh * k;
  const t = r.offscreen('thumb', w, h);
  r.render({ source: src, params: p, geo, view: { x: (w - vw) / 2, y: (h - vh) / 2, w: vw, h: vh }, target: { fb: t.fb, w, h }, bg: [0, 0, 0] });
  const data = r.read(t);
  const img = new ImageData(w, h);
  const row = w * 4;
  for (let y = 0; y < h; y++) img.data.set(data.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  return img;
}

export function toCanvas(img: ImageData, canvas?: HTMLCanvasElement) {
  const c = canvas ?? document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c;
}

/** A JPEG thumbnail of the edited photo (for the library). */
export async function editedThumb(r: Renderer, src: Source, p: Params, geo: Geo, long = 640): Promise<Blob> {
  const fs = frameSize(src.w, src.h, geo.rot90);
  const ow = geo.crop.w * fs.w, oh = geo.crop.h * fs.h;
  const k = long / Math.max(ow, oh);
  const w = Math.max(1, Math.round(ow * k)), h = Math.max(1, Math.round(oh * k));
  const img = renderSmall(r, src, p, geo, w, h, false);
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
}
