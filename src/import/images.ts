// Importing photos and decoding originals for editing.
import { db, originals, uid, type Photo, type Exif, type Shoot } from '../db/db';
import { work } from '../workers/client';
import { BASE_K } from '../edit/math';

export const RAW_EXT = ['raf', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'dng', 'orf', 'rw2', 'pef', 'srw', 'x3f', '3fr', 'iiq', 'rwl', 'raw', 'erf', 'mrw', 'kdc', 'dcr', 'mos'];
export const ACCEPT = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', ...RAW_EXT.map((e) => '.' + e), '.heic', '.heif', '.jpg', '.jpeg', '.png', '.webp'].join(',');

export function kindOf(f: { name: string; type: string }): Photo['kind'] {
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  if (RAW_EXT.includes(ext)) return 'raw';
  if (ext === 'heic' || ext === 'heif' || /hei[cf]/.test(f.type)) return 'heic';
  if (ext === 'png' || f.type === 'image/png') return 'png';
  if (ext === 'webp' || f.type === 'image/webp') return 'webp';
  if (ext === 'jpg' || ext === 'jpeg' || f.type === 'image/jpeg') return 'jpeg';
  if (f.type.startsWith('image/')) return 'other';
  return 'other';
}

// ---------- RAW (LibRaw compiled to WebAssembly, runs in its own worker) ----------

let LibRawCls: any = null;
async function libraw() {
  if (!LibRawCls) LibRawCls = (await import('libraw-wasm')).default;
  return new LibRawCls();
}

function rawExif(m: any): Exif {
  const lens = m?.lens_info?.Lens || m?.lensinfo?.Lens || m?.lens?.Lens || m?.Lens || undefined;
  return {
    make: m?.make || m?.idata?.make, model: m?.model || m?.idata?.model, lens: lens || undefined,
    focal: m?.focal_len || m?.other?.focal_len, aperture: m?.aperture || m?.other?.aperture,
    shutter: m?.shutter || m?.other?.shutter, iso: m?.iso_speed || m?.other?.iso_speed,
    taken: m?.timestamp instanceof Date ? m.timestamp.getTime() : undefined,
    width: m?.width, height: m?.height,
  };
}

/** Rough colour temperature the camera balanced for, from its multipliers. */
function estimateK(m: any): number {
  const cam = m?.cam_mul || m?.color?.cam_mul, pre = m?.pre_mul || m?.color?.pre_mul;
  if (!cam || !pre || !cam[0] || !cam[2] || !pre[0] || !pre[2]) return BASE_K;
  const r = (cam[0] / cam[2]) / (pre[0] / pre[2]);
  const K = BASE_K * Math.pow(2, Math.log2(r) * 0.85);
  return Math.max(2000, Math.min(12000, K));
}

const RAW_OPTS = { outputBps: 16, gamm: [1, 1], noAutoBright: true, useCameraWb: true, outputColor: 1, highlight: 0, userQual: 3, useFujiRotate: -1 };

export interface Decoded { kind: 'bitmap'; bitmap: ImageBitmap }
export interface DecodedLinear { kind: 'linear'; w: number; h: number; data: Uint16Array }

const rawCache = new Map<string, DecodedLinear>();

export async function decodeRaw(id: string, blob: Blob, half = false): Promise<DecodedLinear> {
  const hit = rawCache.get(id + (half ? 'h' : ''));
  if (hit) return hit;
  const lr = await libraw();
  try {
    await lr.open(new Uint8Array(await blob.arrayBuffer()), { ...RAW_OPTS, halfSize: half });
    const img = await lr.imageData();
    if (!img) throw new Error('This RAW file could not be decoded.');
    let data: Uint16Array = img.data instanceof Uint16Array ? img.data : new Uint16Array(img.data.buffer ?? img.data);
    if (img.colors === 4 || img.colors === 1) {
      const n = img.width * img.height, out = new Uint16Array(n * 3);
      for (let i = 0; i < n; i++) { const j = i * img.colors; out[i * 3] = data[j]; out[i * 3 + 1] = data[j + (img.colors > 1 ? 1 : 0)]; out[i * 3 + 2] = data[j + (img.colors > 1 ? 2 : 0)]; }
      data = out;
    }
    const d: DecodedLinear = { kind: 'linear', w: img.width, h: img.height, data };
    rawCache.clear();
    rawCache.set(id + (half ? 'h' : ''), d);
    return d;
  } finally {
    lr.dispose?.();
  }
}

async function rawImport(blob: Blob) {
  const lr = await libraw();
  try {
    await lr.open(new Uint8Array(await blob.arrayBuffer()), { ...RAW_OPTS, halfSize: true });
    const meta = await lr.metadata(true);
    let thumbBlob: Blob | null = null;
    try {
      const t = await lr.thumbnailData();
      if (t && t.format === 'jpeg' && t.data?.length) thumbBlob = new Blob([t.data], { type: 'image/jpeg' });
    } catch { /* no thumbnail */ }
    return { meta, thumbBlob, lr };
  } catch (e) {
    lr.dispose?.();
    throw e;
  }
}

async function bitmapToThumb(bmp: ImageBitmap, blob: Blob | undefined, long: number) {
  return work<{ thumb: Blob; w: number; h: number; exif: Exif }>({ op: 'thumb', bitmap: bmp, blob, long, exif: !!blob }, [bmp]);
}

async function heicBitmap(blob: Blob): Promise<ImageBitmap> {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' } as any); } catch { /* not supported natively */ }
  const { heicTo } = await import('heic-to');
  return heicTo({ blob, type: 'bitmap' });
}

export const THUMB_LONG = 640;

export interface ImportProgress { done: number; total: number; failed: string[] }

export async function importFiles(files: File[], onProgress?: (p: ImportProgress) => void): Promise<Photo[]> {
  const list = files.filter((f) => kindOf(f) !== 'other' || f.type.startsWith('image/'));
  const shoot: Shoot = { id: uid(), at: Date.now(), count: 0, name: '' };
  const out: Photo[] = [];
  const failed: string[] = [];
  let done = 0;
  const one = async (f: File) => {
    const kind = kindOf(f);
    const id = uid();
    try {
      let thumb: Blob, w = 0, h = 0, exif: Exif = {}, baseK: number | undefined;
      if (kind === 'raw') {
        const { meta, thumbBlob, lr } = await rawImport(f);
        try {
          exif = rawExif(meta);
          baseK = estimateK(meta);
          if (thumbBlob) {
            const r = await work<{ thumb: Blob; w: number; h: number }>({ op: 'thumb', blob: thumbBlob, long: THUMB_LONG, exif: false });
            thumb = r.thumb;
          } else {
            const img = await lr.imageData();
            const bmp = await linearToBitmap({ kind: 'linear', w: img.width, h: img.height, data: img.data }, THUMB_LONG);
            thumb = (await bitmapToThumb(bmp, undefined, THUMB_LONG)).thumb;
          }
          w = meta?.width || meta?.sizes?.width || 0; h = meta?.height || meta?.sizes?.height || 0;
          const flip = meta?.flip ?? meta?.sizes?.flip;
          if (flip === 5 || flip === 6) [w, h] = [h, w];
        } finally { lr.dispose?.(); }
      } else if (kind === 'heic') {
        const bmp = await heicBitmap(f);
        const r = await bitmapToThumb(bmp, f, THUMB_LONG);
        thumb = r.thumb; w = r.w; h = r.h; exif = r.exif;
      } else {
        try {
          const r = await work<{ thumb: Blob; w: number; h: number; exif: Exif }>({ op: 'thumb', blob: f, long: THUMB_LONG, exif: true });
          thumb = r.thumb; w = r.w; h = r.h; exif = r.exif;
        } catch {
          const bmp = await createImageBitmap(f);
          const r = await bitmapToThumb(bmp, f, THUMB_LONG);
          thumb = r.thumb; w = r.w; h = r.h; exif = r.exif;
        }
      }
      await originals.put(id, f);
      await db.put('thumbs', thumb, id);
      const p: Photo = {
        id, name: f.name, mime: f.type, kind, size: f.size, importId: shoot.id, added: Date.now() + out.length,
        taken: exif.taken ?? (f.lastModified || null), w, h, rating: 0, flag: 0, exif, edit: null, edited: false,
        snapshots: [], baseK, thumbV: 1,
      };
      await db.put('photos', p);
      out.push(p);
    } catch (e) {
      console.warn('Import failed', f.name, e);
      failed.push(f.name);
    }
    done++;
    onProgress?.({ done, total: list.length, failed });
  };
  // a few at a time: fast, without running out of memory on phones
  const queue = [...list];
  const lanes = Array.from({ length: Math.min(3, queue.length) }, async () => { while (queue.length) await one(queue.shift()!); });
  await Promise.all(lanes);
  if (out.length) {
    shoot.count = out.length;
    const first = out.reduce((a, b) => (a.taken ?? a.added) < (b.taken ?? b.added) ? a : b);
    shoot.name = new Date(first.taken ?? shoot.at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
    await db.put('imports', shoot);
  }
  out.sort((a, b) => a.added - b.added);
  return out;
}

/** Display-ready 8-bit bitmap of decoded RAW data (for thumbnails). */
export async function linearToBitmap(d: DecodedLinear, long: number): Promise<ImageBitmap> {
  const s = Math.min(1, long / Math.max(d.w, d.h));
  const w = Math.max(1, Math.round(d.w * s)), h = Math.max(1, Math.round(d.h * s));
  const img = new ImageData(w, h);
  const lut = new Uint8Array(4096);
  for (let i = 0; i < 4096; i++) { const x = Math.min(1, (i / 4095) * 1.3); lut[i] = Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)); }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.min(d.w - 1, Math.floor(x / s)), sy = Math.min(d.h - 1, Math.floor(y / s));
    const j = (sy * d.w + sx) * 3, o = (y * w + x) * 4;
    img.data[o] = lut[d.data[j] >> 4]; img.data[o + 1] = lut[d.data[j + 1] >> 4]; img.data[o + 2] = lut[d.data[j + 2] >> 4]; img.data[o + 3] = 255;
  }
  return createImageBitmap(img);
}

/** Decode an original for the editor. */
export async function decodeForEdit(p: Photo, maxDim: number, preferHalf = false): Promise<Decoded | DecodedLinear> {
  const blob = await originals.get(p.id);
  if (!blob) throw new Error('The original file is missing.');
  if (p.kind === 'raw') return decodeRaw(p.id, blob, preferHalf);
  let bmp: ImageBitmap = p.kind === 'heic' ? await heicBitmap(blob) : await createImageBitmap(blob, { imageOrientation: 'from-image' } as any);
  if (Math.max(bmp.width, bmp.height) > maxDim) {
    const s = maxDim / Math.max(bmp.width, bmp.height);
    const small = await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * s), resizeHeight: Math.round(bmp.height * s), resizeQuality: 'high' });
    bmp.close();
    bmp = small;
  }
  return { kind: 'bitmap', bitmap: bmp };
}
