// Runs the segmentation worker. The first use downloads the small models once;
// after that they come from the offline cache.
import type { Renderer, Source } from '../gl/renderer';
import type { Params } from '../gl/params';

let worker: Worker | null = null;
let next = 1;
const pending = new Map<number, { res: (b: Blob) => void; rej: (e: Error) => void }>();

function get() {
  if (!worker) {
    worker = new Worker(new URL('./ai.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.res(e.data.blob); else p.rej(new Error(e.data.error));
    };
  }
  return worker;
}

export async function segment(kind: 'subject' | 'people' | 'object', r: Renderer, src: Source, p: Params, point?: [number, number]): Promise<Blob> {
  const px = r.analysisPixels(src, p, 768, false);
  const img = new ImageData(new Uint8ClampedArray(px.data.buffer as ArrayBuffer), px.w, px.h);
  const bitmap = await createImageBitmap(img);
  const base = new URL('./', document.baseURI).href;
  const id = next++;
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    get().postMessage({ id, kind, bitmap, base, point }, [bitmap]);
  });
}
