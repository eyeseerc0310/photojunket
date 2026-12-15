/// <reference lib="webworker" />
// On-device segmentation (MediaPipe, Apache 2.0). Models are served with the
// app and cached for offline use; the photo never leaves this worker.
import { FilesetResolver, ImageSegmenter, InteractiveSegmenter } from '@mediapipe/tasks-vision';

type Kind = 'subject' | 'people' | 'object';
let fileset: any = null;
const segs = new Map<string, any>();

async function get(base: string, model: 'deeplab' | 'people' | 'touch') {
  if (!fileset) fileset = await FilesetResolver.forVisionTasks(base + 'mediapipe', true);
  if (segs.has(model)) return segs.get(model);
  const path = base + 'models/' + { deeplab: 'deeplab_v3.tflite', people: 'selfie_multiclass_256x256.tflite', touch: 'magic_touch.tflite' }[model];
  const opts = { baseOptions: { modelAssetPath: path, delegate: 'CPU' as const }, outputConfidenceMasks: true, outputCategoryMask: false };
  const s = model === 'touch'
    ? await InteractiveSegmenter.createFromOptions(fileset, opts)
    : await ImageSegmenter.createFromOptions(fileset, { ...opts, runningMode: 'IMAGE' });
  segs.set(model, s);
  return s;
}

function toBlob(f: Float32Array, w: number, h: number, invert = false) {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d')!;
  const img = g.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const v = Math.round(255 * Math.max(0, Math.min(1, invert ? 1 - f[i] : f[i])));
    img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c.convertToBlob({ type: 'image/png' });
}

self.onmessage = async (ev: MessageEvent<{ id: number; kind: Kind; bitmap: ImageBitmap; base: string; point?: [number, number] }>) => {
  const { id, kind, bitmap, base, point } = ev.data;
  try {
    const w = bitmap.width, h = bitmap.height;
    let mask: Float32Array | null = null, invert = false;
    if (kind === 'people') {
      const s = await get(base, 'people');
      const r = s.segment(bitmap);
      mask = r.confidenceMasks[0].getAsFloat32Array().slice();
      invert = true; // channel 0 is background
      r.close?.();
    } else if (kind === 'subject') {
      const s = await get(base, 'deeplab');
      const r = s.segment(bitmap);
      const m0 = r.confidenceMasks[0].getAsFloat32Array().slice();
      mask = m0;
      invert = true;
      r.close?.();
      let area = 0;
      for (let i = 0; i < m0.length; i++) area += 1 - m0[i];
      if (area / m0.length < 0.01) {
        // nothing the general model knows: select the object in the middle instead
        const t = await get(base, 'touch');
        const r2 = t.segment(bitmap, { keypoint: { x: 0.5, y: 0.5 } });
        mask = r2.confidenceMasks[0].getAsFloat32Array().slice();
        invert = false;
        r2.close?.();
      }
    } else {
      const t = await get(base, 'touch');
      const r = t.segment(bitmap, { keypoint: { x: point?.[0] ?? 0.5, y: point?.[1] ?? 0.5 } });
      mask = r.confidenceMasks[0].getAsFloat32Array().slice();
      r.close?.();
    }
    const blob = await toBlob(mask!, w, h, invert);
    bitmap.close();
    (self as any).postMessage({ id, ok: true, blob });
  } catch (e: any) {
    (self as any).postMessage({ id, ok: false, error: String(e?.message || e) });
  }
};
