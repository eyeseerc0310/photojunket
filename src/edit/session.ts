// The photo being edited: its settings, unlimited undo history, snapshots,
// GPU source and everything needed to render it.
import { type Settings, normalize, clone, describeChange, isEdited, defaultSettings, type Group, applyGroups } from './settings';
import { Emitter, debounce } from '../ui/dom';
import { store } from '../state';
import { uid, type Photo, type Snapshot } from '../db/db';
import type { Renderer, Source } from '../gl/renderer';
import { prepare, type Params, type LookInput, type SourceInfo } from '../gl/params';
import { decodeForEdit } from '../import/images';
import { MaskRaster } from '../masks/raster';
import { LOOKS } from '../looks/looks';
import { BASE_K } from './math';

export interface HistEntry { label: string; s: Settings; at: number }

type Ev = { change: { live: boolean }; history: void; loaded: void; error: string };

const histories = new Map<string, { entries: HistEntry[]; idx: number }>();

export function resolveLook(s: Settings): LookInput | null {
  const L = s.look;
  if (!L || L.amount <= 0) return null;
  const amount = L.amount / 100;
  if (L.kind === 'builtin') { const d = LOOKS.find((x) => x.id === L.id); return d ? { settings: d.settings, amount } : null; }
  if (L.kind === 'match' && L.data) return { settings: L.data, amount };
  if (L.kind === 'preset') { const p = store.presets.find((x) => x.id === L.id); return p ? { settings: p.settings, amount } : null; }
  if (L.kind === 'lut') {
    const r = store.luts.find((x) => x.id === L.id);
    return r ? { settings: {}, amount, lut: { id: r.id, size: r.size, data: r.data } } : null;
  }
  return null;
}

export function infoFor(p: Photo, src?: { w: number; h: number }): SourceInfo {
  return { w: src?.w ?? p.w, h: src?.h ?? p.h, raw: p.kind === 'raw', baseK: p.kind === 'raw' ? p.baseK ?? BASE_K : BASE_K };
}

export class Session extends Emitter<Ev> {
  photo: Photo;
  s: Settings;
  hist: { entries: HistEntry[]; idx: number };
  source: Source | null = null;
  masks = new MaskRaster();
  private paramsCache: { key: string; p: Params } | null = null;
  private renderer: Renderer;
  disposed = false;

  constructor(photo: Photo, renderer: Renderer) {
    super();
    this.photo = photo;
    this.renderer = renderer;
    this.s = normalize(photo.edit);
    let h = histories.get(photo.id);
    if (!h || JSON.stringify(h.entries[h.idx]?.s) !== JSON.stringify(this.s)) {
      h = { entries: [{ label: photo.edit ? 'Opened' : 'Original', s: clone(this.s), at: Date.now() }], idx: 0 };
      histories.set(photo.id, h);
    }
    this.hist = h;
  }

  async load(maxDim: number) {
    try {
      const d = await decodeForEdit(this.photo, maxDim);
      if (this.disposed) { if (d.kind === 'bitmap') d.bitmap.close(); return; }
      this.source = d.kind === 'bitmap'
        ? this.renderer.sourceFromImage(this.photo.id, d.bitmap)
        : this.renderer.sourceFromLinear(this.photo.id, d.w, d.h, d.data);
      if (d.kind === 'bitmap') d.bitmap.close();
      // keep stored size in step with what was decoded
      if (this.photo.w !== this.source.w || this.photo.h !== this.source.h) {
        const k = Math.max(this.photo.w, this.photo.h) / Math.max(this.source.w, this.source.h);
        if (!this.photo.w || Math.abs(k - 1) < 0.01 || this.photo.kind === 'raw') await store.update(this.photo.id, { w: this.source.w, h: this.source.h });
      }
      this.masks.setSize(this.source.w, this.source.h);
      await this.syncMasks();
      this.emit('loaded');
    } catch (e: any) {
      console.error(e);
      this.emit('error', e?.message || String(e));
    }
  }

  dispose() {
    this.disposed = true;
    if (this.source) this.renderer.disposeSource(this.source);
    this.source = null;
  }

  info(): SourceInfo { return infoFor(this.photo, this.source ?? undefined); }

  params(s = this.s): Params {
    const look = resolveLook(s);
    const key = JSON.stringify(s) + (look?.lut?.id ?? '');
    if (s === this.s && this.paramsCache?.key === key) return this.paramsCache.p;
    const p = prepare(s, this.info(), look);
    if (s === this.s) this.paramsCache = { key, p };
    return p;
  }

  async syncMasks() {
    if (!this.source) return;
    await this.masks.loadAi(this.s.masks);
    const { layers, keys } = this.masks.layersFor(this.s.masks);
    this.renderer.setMasks(this.source, layers as any, keys);
  }

  /** Live change (while dragging): render, no history entry. */
  preview(next: Settings) {
    this.s = next;
    this.emit('change', { live: true });
  }

  /** Finished change: becomes one step in the history. */
  commit(next: Settings = this.s, label?: string) {
    const prev = this.hist.entries[this.hist.idx].s;
    this.s = next;
    if (JSON.stringify(prev) === JSON.stringify(next)) { this.emit('change', { live: false }); return; }
    const entry: HistEntry = { label: label ?? describeChange(prev, next), s: clone(next), at: Date.now() };
    this.hist.entries.splice(this.hist.idx + 1);
    this.hist.entries.push(entry);
    this.hist.idx = this.hist.entries.length - 1;
    this.emit('change', { live: false });
    this.emit('history');
    this.save();
    this.onCommit?.(prev, next);
  }
  onCommit?: (prev: Settings, next: Settings) => void;

  /** Change one thing with a function, committed straight away. */
  edit(f: (s: Settings) => void, label?: string) {
    const n = clone(this.s);
    f(n);
    this.commit(n, label);
  }

  canUndo() { return this.hist.idx > 0; }
  canRedo() { return this.hist.idx < this.hist.entries.length - 1; }
  undo() { if (this.canUndo()) this.jump(this.hist.idx - 1); }
  redo() { if (this.canRedo()) this.jump(this.hist.idx + 1); }
  jump(i: number) {
    this.hist.idx = Math.max(0, Math.min(this.hist.entries.length - 1, i));
    this.s = clone(this.hist.entries[this.hist.idx].s);
    this.emit('change', { live: false });
    this.emit('history');
    this.save();
  }

  resetAll() { this.commit(defaultSettings(), 'Revert to original'); }

  pasteGroups(src: Settings, groups: Group[], label = 'Paste settings') {
    this.commit(applyGroups(this.s, src, groups), label);
  }

  // ---------- snapshots ----------

  async snapshot(name: string) {
    const snap: Snapshot = { id: uid(), name, at: Date.now(), settings: clone(this.s) };
    await store.update(this.photo.id, { snapshots: [...(this.photo.snapshots || []), snap] });
    this.emit('history');
  }
  async deleteSnapshot(id: string) {
    await store.update(this.photo.id, { snapshots: this.photo.snapshots.filter((x) => x.id !== id) });
    this.emit('history');
  }
  restoreSnapshot(id: string) {
    const snap = this.photo.snapshots.find((x) => x.id === id);
    if (snap) this.commit(normalize(clone(snap.settings)), 'Snapshot: ' + snap.name);
  }

  // ---------- saving ----------

  save = debounce(() => this.saveNow(), 400);
  async saveNow() {
    const edited = isEdited(this.s);
    await store.update(this.photo.id, { edit: edited ? clone(this.s) : null, edited });
    this.thumbDirty = true;
    this.onSaved?.();
  }
  thumbDirty = false;
  onSaved?: () => void;
}
