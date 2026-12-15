// App state shared by every view.
import { db, originals, type Photo, type Shoot, type Preset, type LutRec } from './db/db';
import { Emitter, isPhoneLayout, PHONE_MQ } from './ui/dom';

export type Mode = 'library' | 'edit';
export interface Filter {
  minRating: number;
  flag: 'all' | 'picks' | 'rejects' | 'unflagged' | 'hideRejects';
  edited: 'all' | 'edited' | 'unedited';
  sort: 'imported' | 'taken' | 'rating' | 'name';
  dir: 1 | -1;
}
export interface Prefs { theme: 'system' | 'light' | 'dark'; accent: string; thumb: number; sidebar: boolean; sidebarPhone: boolean; info: boolean; clip: boolean; grid: boolean }

type Events = { photos: void; photo: string; selection: void; mode: Mode; current: string | null; filter: void; prefs: void; presets: void };

const PREFS_KEY = 'pj.prefs';
const defaultPrefs: Prefs = { theme: 'system', accent: '#0a84ff', thumb: 180, sidebar: true, sidebarPhone: false, info: false, clip: false, grid: true };

class Store extends Emitter<Events> {
  photos = new Map<string, Photo>();
  shoots = new Map<string, Shoot>();
  presets: Preset[] = [];
  luts: LutRec[] = [];
  selection = new Set<string>();
  current: string | null = null;
  mode: Mode = 'library';
  selecting = false;
  filter: Filter = { minRating: 0, flag: 'all', edited: 'all', sort: 'imported', dir: -1 };
  prefs: Prefs = { ...defaultPrefs, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
  private thumbUrls = new Map<string, { v: number; url: string }>();

  async load() {
    const [photos, shoots, presets, luts] = await Promise.all([db.all<Photo>('photos'), db.all<Shoot>('imports'), db.all<Preset>('presets'), db.all<LutRec>('luts')]);
    photos.forEach((p) => this.photos.set(p.id, p));
    shoots.forEach((s) => this.shoots.set(s.id, s));
    this.presets = presets.sort((a, b) => a.at - b.at);
    this.luts = luts.sort((a, b) => a.at - b.at);
    this.emit('photos');
  }

  setPrefs(p: Partial<Prefs>) {
    Object.assign(this.prefs, p);
    localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    this.emit('prefs');
  }

  /** Photos as the library shows them: filtered and sorted. */
  visible(): Photo[] {
    const f = this.filter;
    let list = [...this.photos.values()].filter((p) => {
      if (p.rating < f.minRating) return false;
      if (f.flag === 'picks' && p.flag !== 1) return false;
      if (f.flag === 'rejects' && p.flag !== -1) return false;
      if (f.flag === 'unflagged' && p.flag !== 0) return false;
      if (f.flag === 'hideRejects' && p.flag === -1) return false;
      if (f.edited === 'edited' && !p.edited) return false;
      if (f.edited === 'unedited' && p.edited) return false;
      return true;
    });
    const by: Record<Filter['sort'], (a: Photo, b: Photo) => number> = {
      imported: (a, b) => a.added - b.added,
      taken: (a, b) => (a.taken ?? a.added) - (b.taken ?? b.added),
      rating: (a, b) => a.rating - b.rating || a.added - b.added,
      name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
    };
    list.sort(by[f.sort]);
    if (f.dir < 0) list.reverse();
    return list;
  }

  /** Visible photos grouped by import (one group per shoot), newest shoot first. */
  groups(): { shoot: Shoot; photos: Photo[] }[] {
    const vis = this.visible();
    const m = new Map<string, Photo[]>();
    for (const p of vis) { if (!m.has(p.importId)) m.set(p.importId, []); m.get(p.importId)!.push(p); }
    const out = [...m.entries()].map(([id, photos]) => ({ shoot: this.shoots.get(id) ?? { id, at: photos[0].added, count: photos.length, name: 'Imported' }, photos }));
    out.sort((a, b) => b.shoot.at - a.shoot.at);
    return out;
  }

  /** Photos in display order (for next/previous navigation). */
  ordered(): Photo[] { return this.groups().flatMap((g) => g.photos); }

  async update(id: string, patch: Partial<Photo>) {
    const p = this.photos.get(id);
    if (!p) return;
    Object.assign(p, patch);
    await db.put('photos', p);
    this.emit('photo', id);
  }

  async remove(ids: string[]) {
    for (const id of ids) {
      const p = this.photos.get(id);
      if (!p) continue;
      this.photos.delete(id);
      this.selection.delete(id);
      await db.del('photos', id);
      await db.del('thumbs', id);
      await originals.del(id);
      for (const m of p.edit?.masks ?? []) for (const c of m.components) if (c.type === 'ai') await db.del('blobs', c.blob);
      const s = this.shoots.get(p.importId);
      if (s) {
        s.count--;
        if (s.count <= 0) { this.shoots.delete(s.id); await db.del('imports', s.id); } else await db.put('imports', s);
      }
      const t = this.thumbUrls.get(id);
      if (t) { URL.revokeObjectURL(t.url); this.thumbUrls.delete(id); }
    }
    if (this.current && !this.photos.has(this.current)) this.current = null;
    this.emit('photos');
    this.emit('selection');
  }

  async thumbUrl(id: string): Promise<string | null> {
    const p = this.photos.get(id);
    if (!p) return null;
    const hit = this.thumbUrls.get(id);
    if (hit && hit.v === p.thumbV) return hit.url;
    const blob = await db.get<Blob>('thumbs', id);
    if (!blob) return null;
    if (hit) URL.revokeObjectURL(hit.url);
    const url = URL.createObjectURL(blob);
    this.thumbUrls.set(id, { v: p.thumbV, url });
    return url;
  }

  async setThumb(id: string, blob: Blob) {
    const p = this.photos.get(id);
    if (!p) return;
    await db.put('thumbs', blob, id);
    p.thumbV = (p.thumbV || 0) + 1;
    await db.put('photos', p);
    this.emit('photo', id);
  }

  select(ids: string[], mode: 'set' | 'add' | 'toggle' = 'set') {
    if (mode === 'set') this.selection = new Set(ids);
    else for (const id of ids) {
      if (mode === 'toggle' && this.selection.has(id)) this.selection.delete(id); else this.selection.add(id);
    }
    this.emit('selection');
  }

  setMode(m: Mode) { if (this.mode !== m) { this.mode = m; this.emit('mode', m); } }
  setCurrent(id: string | null) { if (this.current !== id) { this.current = id; this.emit('current', id); } }

  /** Photos an action applies to: the selection, or the current photo. */
  targets(): string[] {
    if (this.selection.size) return this.ordered().filter((p) => this.selection.has(p.id)).map((p) => p.id);
    return this.current ? [this.current] : [];
  }
}

export const store = new Store();

/** The photo sidebar has its own setting in the phone layout, where it covers the photo. */
export function sidebarOpen() { return isPhoneLayout() ? store.prefs.sidebarPhone : store.prefs.sidebar; }
export function toggleSidebar() { if (isPhoneLayout()) store.setPrefs({ sidebarPhone: !store.prefs.sidebarPhone }); else store.setPrefs({ sidebar: !store.prefs.sidebar }); }
matchMedia(PHONE_MQ).addEventListener('change', () => store.emit('prefs'));

export function applyTheme() {
  const { theme, accent } = store.prefs;
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', theme);
  root.style.setProperty('--accent', accent);
  const meta = document.querySelector('meta[name="theme-color"]');
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  meta?.setAttribute('content', dark ? '#000000' : '#f5f5f7');
}
