// Export: a simple sheet with presets (Instagram, Web, Full quality, Custom),
// optional before/after images, zip or one-by-one, progress, and the share
// sheet on phones. Rendering is tiled on the GPU at full resolution; encoding
// and zipping happen in a worker. Nothing leaves the device unless you share it.
import { h, icon, isTouch } from '../ui/dom';
import { dialog, segmented, slider, toggle, toast } from '../ui/controls';
import { store } from '../state';
import { Session } from '../edit/session';
import type { Renderer, Source } from '../gl/renderer';
import type { Params } from '../gl/params';
import { frameSize, type Geo } from '../edit/math';
import { buildExif } from '../export/exif';
import { work } from '../workers/client';

type PresetId = 'instagram' | 'web' | 'full' | 'custom';
type Fmt = 'jpeg' | 'png' | 'webp';
type Extra = 'none' | 'split' | 'side';
export interface ExportOpts {
  preset: PresetId;
  igRatio: '4:5' | '1:1' | 'as';
  format: Fmt; quality: number;
  size: 'original' | 'long'; long: number;
  sharpen: 0 | 1 | 2; p3: boolean; meta: boolean;
  extra: Extra; together: 'zip' | 'each';
}

const KEY = 'pj.export';
const def: ExportOpts = { preset: 'web', igRatio: '4:5', format: 'jpeg', quality: 90, size: 'long', long: 3000, sharpen: 1, p3: false, meta: true, extra: 'none', together: 'zip' };
const load = (): ExportOpts => ({ ...def, ...JSON.parse(localStorage.getItem(KEY) || '{}') });

/** The concrete settings each preset uses. */
function resolve(o: ExportOpts) {
  switch (o.preset) {
    case 'instagram': return { format: 'jpeg' as Fmt, quality: 0.9, width: 1080, long: 0, sharpen: 1, p3: false, meta: false, ratio: o.igRatio === '4:5' ? 4 / 5 : o.igRatio === '1:1' ? 1 : 0 };
    case 'web': return { format: 'jpeg' as Fmt, quality: 0.8, width: 0, long: 2048, sharpen: 1, p3: false, meta: true, ratio: 0 };
    case 'full': return { format: 'jpeg' as Fmt, quality: 0.95, width: 0, long: 0, sharpen: 0, p3: false, meta: true, ratio: 0 };
    default: return { format: o.format, quality: o.quality / 100, width: 0, long: o.size === 'long' ? o.long : 0, sharpen: o.sharpen, p3: o.p3, meta: o.meta, ratio: 0 };
  }
}

export function openExport(ids: string[], renderer: Renderer, current: Session | null) {
  if (!ids.length) { toast('Choose photos to export first.'); return; }
  const o = load();
  const save = () => localStorage.setItem(KEY, JSON.stringify(o));
  const body = h('div', { class: 'col', style: { gap: '18px' } });
  const go = h('button', { class: 'btn primary' }, icon('share', 16), 'Export');
  const cancel = h('button', { class: 'btn' }, 'Cancel');
  const d = dialog({ title: ids.length === 1 ? 'Export photo' : `Export ${ids.length} photos`, body, foot: [cancel, go] });
  cancel.addEventListener('click', () => d.close());

  const card = (id: PresetId, title: string, sub: string, ic: string) => {
    const b = h('button', { class: 'preset-card' + (o.preset === id ? ' on' : ''), 'aria-pressed': String(o.preset === id) }, icon(ic, 22), h('div', null, h('div', { class: 'pc-title' }, title), h('div', { class: 'caption' }, sub)));
    b.addEventListener('click', () => { o.preset = id; save(); paint(); });
    return b;
  };
  const row = (label: string, ctl: HTMLElement, help?: string) => h('div', { class: 'form-row' }, h('label', null, label, help ? h('span', { class: 'caption', style: { display: 'block', fontWeight: '400' } }, help) : null), ctl);

  const paint = () => {
    const opts: HTMLElement[] = [];
    if (o.preset === 'instagram') {
      opts.push(row('Shape', segmented([{ id: '4:5', label: '4:5' }, { id: '1:1', label: '1:1' }, { id: 'as', label: 'As cropped' }], o.igRatio, (v) => { o.igRatio = v; save(); }).el, '1080 px wide, centred'));
    }
    if (o.preset === 'custom') {
      opts.push(row('Format', segmented([{ id: 'jpeg', label: 'JPEG' }, { id: 'png', label: 'PNG' }, { id: 'webp', label: 'WebP' }], o.format, (v) => { o.format = v; save(); paint(); }).el));
      const longIn = h('input', { class: 'text-input', type: 'number', min: 64, max: 16384, value: o.long, style: { width: '96px' } }) as HTMLInputElement;
      longIn.addEventListener('change', () => { o.long = Math.max(64, Math.min(16384, +longIn.value || 2048)); longIn.value = String(o.long); save(); });
      longIn.addEventListener('keydown', (e) => e.stopPropagation());
      opts.push(row('Size', h('div', { class: 'row', style: { gap: '8px' } },
        segmented([{ id: 'original', label: 'Original' }, { id: 'long', label: 'Long edge' }], o.size, (v) => { o.size = v; save(); paint(); }).el,
        o.size === 'long' ? h('span', { class: 'row', style: { gap: '4px' } }, longIn, h('span', { class: 'caption' }, 'px')) : null)));
      if (o.format !== 'png') opts.push(slider({ label: 'Quality', min: 40, max: 100, step: 1, value: o.quality, def: 90, fmt: (v) => v + '%', onCommit: (v) => { o.quality = v; save(); }, onInput: (v) => { o.quality = v; } }).el);
      opts.push(row('Sharpen for screen', segmented([{ id: '0', label: 'Off' }, { id: '1', label: 'Low' }, { id: '2', label: 'High' }], String(o.sharpen) as '0' | '1' | '2', (v) => { o.sharpen = +v as 0 | 1 | 2; save(); }).el, 'Adds crispness lost when shrinking'));
      opts.push(row('Colour space', segmented([{ id: 'srgb', label: 'sRGB' }, { id: 'p3', label: 'Display P3' }], o.p3 ? 'p3' : 'srgb', (v) => { o.p3 = v === 'p3'; save(); }).el, 'sRGB is safest for the web'));
      opts.push(row('Camera details', toggle(o.meta, (v) => { o.meta = v; save(); }).el, 'Camera, lens and exposure (JPEG); location is never included'));
    }
    opts.push(row('Also make', segmented([{ id: 'none', label: 'Nothing' }, { id: 'split', label: 'Before/after' }, { id: 'side', label: 'Side by side' }], o.extra, (v) => { o.extra = v; save(); }).el, 'Extra image showing the original next to your edit'));
    if (ids.length > 1) opts.push(row('Save as', segmented([{ id: 'zip', label: 'One zip file' }, { id: 'each', label: 'Separate files' }], o.together, (v) => { o.together = v; save(); }).el));
    body.replaceChildren(
      h('div', { class: 'preset-grid' },
        card('instagram', 'Instagram', '1080 px · 4:5 or 1:1', 'square'),
        card('web', 'Web', '2048 px · small file', 'globe'),
        card('full', 'Full quality', 'Original size · JPEG', 'image'),
        card('custom', 'Custom', 'Format, size, quality…', 'settings')),
      h('div', { class: 'col', style: { gap: '12px' } }, ...opts),
      h('p', { class: 'caption', style: { margin: '0', display: 'flex', alignItems: 'center', gap: '6px' } }, icon('lock', 12), 'Exported on this device. Nothing is uploaded.'));
  };
  paint();
  go.addEventListener('click', () => { d.close(); runExport(ids, o, renderer, current); });
}

// ---------- rendering ----------

const TILE = 2048;

/** Render one or more views of a photo into an RGBA buffer, tile by tile. */
function renderTiled(r: Renderer, W: number, H: number, views: { src: Source; p: Params; geo: Geo; x: number; y: number; w: number; h: number; before?: 'all' }[], sharpen: number, p3: boolean, bg: [number, number, number]) {
  const out = new Uint8ClampedArray(W * H * 4);
  const tile = r.offscreen('tile', Math.min(TILE, W), Math.min(TILE, H));
  const buf = new Uint8Array(tile.w * tile.h * 4);
  for (let ty = 0; ty < H; ty += tile.h) for (let tx = 0; tx < W; tx += tile.w) {
    const tw = Math.min(tile.w, W - tx), th = Math.min(tile.h, H - ty);
    let first = true;
    for (const v of views) {
      // a view that misses this tile is skipped (the first one clears the tile)
      if (!first && (v.x >= tx + tw || v.x + v.w <= tx || v.y >= ty + th || v.y + v.h <= ty)) continue;
      const clip = first ? { x: 0, y: 0, w: tw, h: th } : { x: Math.max(0, v.x - tx), y: Math.max(0, v.y - ty), w: Math.min(tw, v.x + v.w - tx) - Math.max(0, v.x - tx), h: Math.min(th, v.y + v.h - ty) - Math.max(0, v.y - ty) };
      if (clip.w <= 0 || clip.h <= 0) { first = false; continue; }
      r.render({ source: v.src, params: v.p, geo: v.geo, view: { x: v.x - tx, y: v.y - ty, w: v.w, h: v.h }, target: { fb: tile.fb, w: tile.w, h: tile.h }, clip, bg, quality: 1, outSharpen: sharpen, p3, before: v.before });
      first = false;
    }
    r.read(tile, 0, tile.h - th, tw, th, buf);
    // GL rows are bottom-first
    for (let y = 0; y < th; y++) {
      const srcRow = (th - 1 - y) * tw * 4;
      out.set(buf.subarray(srcRow, srcRow + tw * 4), ((ty + y) * W + tx) * 4);
    }
  }
  return out;
}

/** Narrow the crop (centred) to a width:height ratio. */
function cropTo(geo: Geo, W: number, H: number, ratio: number): Geo {
  if (!ratio) return geo;
  const fs = frameSize(W, H, geo.rot90);
  const c = { ...geo.crop };
  const cur = (c.w * fs.w) / (c.h * fs.h);
  if (cur > ratio) { const nw = (c.h * fs.h * ratio) / fs.w; c.x += (c.w - nw) / 2; c.w = nw; }
  else { const nh = (c.w * fs.w) / ratio / fs.h; c.y += (c.h - nh) / 2; c.h = nh; }
  return { ...geo, crop: c };
}

const baseName = (n: string) => n.replace(/\.[^.]+$/, '');
const extFor = (mime: string) => (mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg');

export async function runExport(ids: string[], o: ExportOpts, r: Renderer, current: Session | null) {
  const R = resolve(o);
  const t = toast(`Exporting ${ids.length === 1 ? '1 photo' : ids.length + ' photos'}…`, { progress: true });
  const files: { name: string; blob: Blob }[] = [];
  const names = new Set<string>();
  const unique = (n: string) => { let s = n, k = 2; while (names.has(s)) { s = n.replace(/(\.[^.]+)$/, `-${k++}$1`); } names.add(s); return s; };
  const steps = ids.length * (o.extra === 'none' ? 1 : 2);
  let done = 0;
  try {
    for (const id of ids) {
      const p = store.photos.get(id);
      if (!p) continue;
      let s: Session, own = false;
      if (current?.photo.id === id && current.source) s = current;
      else {
        s = new Session(p, r);
        own = true;
        await s.load(Math.min(r.maxTex, 8192));
        if (!s.source) { s.dispose(); continue; }
      }
      try {
        const src = s.source!;
        const geo = cropTo(s.s.geometry, src.w, src.h, R.ratio);
        const fs = frameSize(src.w, src.h, geo.rot90);
        const ow = geo.crop.w * fs.w, oh = geo.crop.h * fs.h;
        const k = R.width ? R.width / ow : R.long ? Math.min(1, R.long / Math.max(ow, oh)) : 1;
        const W = Math.max(1, Math.round(ow * k)), H = Math.max(1, Math.round(oh * k));
        const sharpen = R.sharpen === 0 ? 0 : (R.sharpen === 1 ? 0.35 : 0.75) * (k < 0.9 ? 1 : 0.5);
        const params = s.params();
        const mime = 'image/' + R.format;
        const exif = R.meta && R.format === 'jpeg' ? buildExif({ ...p.exif, width: W, height: H }) : null;
        const encode = async (w: number, hh: number, data: Uint8ClampedArray, q = R.quality) => {
          const res = await work<{ blob: Blob }>({ op: 'encode', w, h: hh, data, type: mime, quality: q, p3: R.p3, exif }, [data.buffer]);
          return res.blob;
        };
        const data = renderTiled(r, W, H, [{ src, p: params, geo, x: 0, y: 0, w: W, h: H }], sharpen, R.p3, [0, 0, 0]);
        const blob = await encode(W, H, data);
        files.push({ name: unique(baseName(p.name) + '.' + extFor(blob.type)), blob });
        t.update(++done / steps, `Exporting ${Math.min(ids.length, files.length)} of ${ids.length}…`);
        if (o.extra !== 'none') {
          let data2: Uint8ClampedArray, w2 = W, h2 = H;
          if (o.extra === 'split') {
            data2 = renderTiled(r, W, H, [{ src, p: params, geo, x: 0, y: 0, w: W, h: H }], sharpen, R.p3, [0, 0, 0]);
            const before = renderTiled(r, W, H, [{ src, p: params, geo, x: 0, y: 0, w: W, h: H, before: 'all' }], sharpen, R.p3, [0, 0, 0]);
            const half = Math.round(W / 2), line = Math.max(2, Math.round(W / 600));
            for (let y = 0; y < H; y++) {
              const row = y * W * 4;
              data2.set(before.subarray(row, row + half * 4), row);
              for (let x = half - (line >> 1); x < half - (line >> 1) + line; x++) data2.fill(255, row + x * 4, row + x * 4 + 4);
            }
          } else {
            const gap = Math.round(Math.max(W, H) * 0.02);
            w2 = W * 2 + gap * 3; h2 = H + gap * 2;
            data2 = renderTiled(r, w2, h2, [
              { src, p: params, geo, x: gap, y: gap, w: W, h: H, before: 'all' },
              { src, p: params, geo, x: gap * 2 + W, y: gap, w: W, h: H },
            ], sharpen, R.p3, [1, 1, 1]);
          }
          const b2 = await encode(w2, h2, data2);
          files.push({ name: unique(baseName(p.name) + (o.extra === 'split' ? '-before-after.' : '-side-by-side.') + extFor(b2.type)), blob: b2 });
          t.update(++done / steps);
        }
      } finally {
        if (own) s.dispose();
      }
    }
    r.trim();
    if (!files.length) { t.done('Nothing was exported.'); return; }
    const total = files.reduce((a, f) => a + f.blob.size, 0);
    const mb = (total / 1048576).toFixed(total > 10485760 ? 0 : 1);
    // phones: offer the share sheet (needs a fresh tap, so it's a button)
    const shareFiles = files.map((f) => new File([f.blob], f.name, { type: f.blob.type }));
    const canShare = isTouch() && !!navigator.canShare?.({ files: shareFiles });
    if (canShare) {
      t.close();
      toast(`${files.length === 1 ? 'Photo' : files.length + ' files'} ready · ${mb} MB`, { ms: 30000, action: { label: 'Save or share', run: () => navigator.share({ files: shareFiles }).catch(() => {}) } });
      return;
    }
    if (files.length > 1 && o.together === 'zip') {
      t.update(1, 'Making zip…');
      const arr = await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.blob.arrayBuffer()) })));
      const { blob } = await work<{ blob: Blob }>({ op: 'zip', files: arr }, arr.map((a) => a.data.buffer));
      download(blob, `photojunket-${new Date().toISOString().slice(0, 10)}.zip`);
    } else {
      for (const f of files) { download(f.blob, f.name); await new Promise((res) => setTimeout(res, 250)); }
    }
    t.done(`Exported ${files.length === 1 ? files[0].name : files.length + ' files'} · ${mb} MB`, 3500);
  } catch (e: any) {
    console.error(e);
    r.trim();
    t.done('Export failed: ' + (e?.message || e), 6000);
  }
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name, style: { display: 'none' } }) as HTMLAnchorElement;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
