// Library: thumbnails grouped by import, with a size slider, ratings, flags,
// filters and sorting, multi-select, and the info (EXIF) panel.
import { h, icon, clear } from '../ui/dom';
import { menu, tip, toast } from '../ui/controls';
import { store } from '../state';
import type { Photo, Exif } from '../db/db';
import { importFiles, ACCEPT } from '../import/images';

export function stars(n: number, onSet: (n: number) => void, size = 15) {
  const box = h('div', { class: 'stars', role: 'radiogroup', 'aria-label': 'Rating' });
  for (let i = 1; i <= 5; i++) {
    const b = h('button', { class: i <= n ? 'on' : '', 'aria-label': i + ' star' + (i > 1 ? 's' : '') }, icon('star', size));
    b.addEventListener('click', (e) => { e.stopPropagation(); onSet(n === i ? 0 : i); });
    box.appendChild(b);
  }
  return box;
}

export function tileFor(p: Photo, o: { compact?: boolean } = {}) {
  const img = h('img', { alt: p.name, draggable: false, decoding: 'async' }) as HTMLImageElement;
  img.onload = () => img.classList.add('loaded');
  store.thumbUrl(p.id).then((u) => { if (u) img.src = u; });
  const badges = h('div', { class: 'badges' },
    p.flag === 1 ? h('span', { class: 'badge pick', title: 'Pick' }, icon('flag', 11, 2.5)) : null,
    p.flag === -1 ? h('span', { class: 'badge reject', title: 'Rejected' }, icon('x', 11, 3)) : null,
    p.rating ? h('span', { class: 'badge' }, String(p.rating), icon('star', 10, 2.5)) : null,
    p.edited && !o.compact ? h('span', { class: 'badge', title: 'Edited' }, icon('sliders', 11, 2.2)) : null,
    p.kind === 'raw' && !o.compact ? h('span', { class: 'badge' }, 'RAW') : null);
  const t = h('div', { class: 'tile' + (store.selection.has(p.id) ? ' selected' : '') + (p.flag === -1 ? ' reject' : ''), 'data-id': p.id, title: p.name, tabindex: 0 },
    img, badges, h('span', { class: 'check' }, icon('check', 14, 3)));
  return t;
}

export class Library {
  el: HTMLElement;
  scroll: HTMLElement;
  bar: HTMLElement;
  selectBar: HTMLElement;
  infoEl: HTMLElement;
  onOpen?: (id: string) => void;
  onCull?: (id?: string) => void;
  onBatch?: (action: string, anchor?: Element) => void;
  private anchor: string | null = null;

  constructor() {
    this.scroll = h('div', { class: 'lib-scroll scroll' });
    this.bar = h('div', { class: 'lib-bar' });
    this.selectBar = h('div', { class: 'select-bar material hidden' });
    this.infoEl = h('aside', { class: 'info-panel scroll hidden' });
    const main = h('div', { class: 'library' }, this.bar, this.scroll, this.selectBar, h('div', { class: 'drop-veil' }, 'Drop photos to import'));
    this.el = h('div', { class: 'row', style: { flex: '1', minWidth: '0', alignItems: 'stretch', gap: '0' } }, main, this.infoEl);
    this.paintBar();
    store.on('photos', () => this.paint());
    store.on('filter', () => this.paint());
    store.on('photo', (id) => this.repaintTile(id));
    store.on('selection', () => this.paintSelection());
    store.on('prefs', () => { this.scroll.style.setProperty('--tile', store.prefs.thumb + 'px'); this.paintInfo(); });
    this.scroll.style.setProperty('--tile', store.prefs.thumb + 'px');
    this.scroll.addEventListener('click', (e) => this.onTileClick(e));
    this.scroll.addEventListener('dblclick', (e) => { const t = (e.target as HTMLElement).closest('.tile') as HTMLElement; if (t) this.onOpen?.(t.dataset.id!); });
    this.scroll.addEventListener('keydown', (e) => { const t = (e.target as HTMLElement).closest('.tile') as HTMLElement; if (t && e.key === 'Enter') this.onOpen?.(t.dataset.id!); });
    // pinch on the grid changes thumbnail size
    let pinch: { d: number; s: number } | null = null;
    const touches = new Map<number, PointerEvent>();
    this.scroll.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') touches.set(e.pointerId, e); if (touches.size === 2) { const [a, b] = [...touches.values()]; pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), s: store.prefs.thumb }; } });
    this.scroll.addEventListener('pointermove', (e) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, e);
      if (pinch && touches.size === 2) { const [a, b] = [...touches.values()]; const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); store.setPrefs({ thumb: Math.round(Math.max(70, Math.min(360, (pinch.s * d) / pinch.d))) }); }
    });
    const end = (e: PointerEvent) => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
    this.scroll.addEventListener('pointerup', end);
    this.scroll.addEventListener('pointercancel', end);
  }

  // ---------- header bar ----------

  paintBar() {
    const f = store.filter;
    const filterBtn = h('button', { class: 'btn sm' + (f.minRating || f.flag !== 'all' || f.edited !== 'all' ? ' primary' : '') }, icon('filter', 15), 'Filter');
    filterBtn.addEventListener('click', () => menu(filterBtn, [
      { heading: 'Rating' },
      ...[0, 1, 2, 3, 4, 5].map((r) => ({ label: r ? '★'.repeat(r) + (r < 5 ? ' and up' : '') : 'Any rating', checked: f.minRating === r, onClick: () => { f.minRating = r; this.filterChanged(); } })),
      { sep: true }, { heading: 'Flag' },
      ...([['all', 'All'], ['picks', 'Picks'], ['unflagged', 'Unflagged'], ['rejects', 'Rejected'], ['hideRejects', 'Hide rejected']] as const).map(([id, l]) => ({ label: l, checked: f.flag === id, onClick: () => { f.flag = id; this.filterChanged(); } })),
      { sep: true }, { heading: 'Edits' },
      ...([['all', 'All'], ['edited', 'Edited'], ['unedited', 'Not edited']] as const).map(([id, l]) => ({ label: l, checked: f.edited === id, onClick: () => { f.edited = id; this.filterChanged(); } })),
    ]));
    const sortBtn = h('button', { class: 'btn sm' }, icon('sort', 15), { imported: 'Imported', taken: 'Date taken', rating: 'Rating', name: 'Name' }[f.sort]);
    sortBtn.addEventListener('click', () => menu(sortBtn, [
      ...([['imported', 'Date imported'], ['taken', 'Date taken'], ['rating', 'Rating'], ['name', 'File name']] as const).map(([id, l]) => ({ label: l, checked: f.sort === id, onClick: () => { f.sort = id; this.filterChanged(); } })),
      { sep: true },
      { label: 'Newest first', checked: f.dir < 0, onClick: () => { f.dir = -1; this.filterChanged(); } },
      { label: 'Oldest first', checked: f.dir > 0, onClick: () => { f.dir = 1; this.filterChanged(); } },
    ]));
    const size = h('input', { type: 'range', min: 70, max: 360, value: store.prefs.thumb, class: 'size-slider', 'aria-label': 'Thumbnail size', style: { accentColor: 'var(--accent)' } }) as HTMLInputElement;
    size.addEventListener('input', () => store.setPrefs({ thumb: +size.value }));
    const selectBtn = h('button', { class: 'btn sm' + (store.selecting ? ' primary' : '') }, store.selecting ? 'Done' : 'Select');
    selectBtn.addEventListener('click', () => { store.selecting = !store.selecting; if (!store.selecting) store.select([]); this.paintBar(); this.paintSelection(); });
    const count = store.visible().length, total = store.photos.size;
    clear(this.bar).append(
      h('div', { class: 'title-lg grow' }, 'Library', h('span', { class: 'caption', style: { marginLeft: '10px', fontSize: '13px', fontWeight: '500' } }, total ? (count === total ? `${total} photo${total === 1 ? '' : 's'}` : `${count} of ${total}`) : '')),
      filterBtn, sortBtn,
      h('span', { class: 'hide-phone', style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, icon('image', 13), size, icon('image', 19)),
      tip(h('button', { class: 'icon-btn' + (store.prefs.info ? ' on' : ''), onclick: () => store.setPrefs({ info: !store.prefs.info }) }, icon('info', 18)), 'Info (I)'),
      selectBtn);
    this.el.classList.toggle('selecting', store.selecting);
    this.scroll.classList.toggle('selecting', store.selecting);
  }

  private filterChanged() { store.emit('filter'); this.paintBar(); }

  // ---------- grid ----------

  paint() {
    this.paintBar();
    const groups = store.groups();
    if (!store.photos.size) { this.scroll.replaceChildren(this.empty()); this.paintSelection(); return; }
    if (!groups.length) { this.scroll.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'col', style: { alignItems: 'center' } }, h('div', { class: 'title' }, 'No photos match'), h('button', { class: 'btn', onclick: () => { Object.assign(store.filter, { minRating: 0, flag: 'all', edited: 'all' }); this.filterChanged(); } }, 'Clear filters')))); return; }
    this.scroll.replaceChildren(...groups.map((g) => h('section', { class: 'shoot' },
      h('div', { class: 'shoot-head' }, h('span', { class: 'title' }, g.shoot.name || 'Import'),
        h('span', { class: 'caption' }, `${g.photos.length} photo${g.photos.length === 1 ? '' : 's'} · imported ${new Date(g.shoot.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn plain sm', onclick: () => { store.selecting = true; store.select(g.photos.map((p) => p.id), 'add'); this.paintBar(); } }, 'Select')),
      h('div', { class: 'grid' }, ...g.photos.map((p) => tileFor(p))))));
    this.paintSelection();
  }

  private repaintTile(id: string) {
    const t = this.scroll.querySelector(`.tile[data-id="${id}"]`);
    const p = store.photos.get(id);
    if (t && p) t.replaceWith(tileFor(p));
    if (store.current === id || store.selection.has(id)) this.paintInfo();
  }

  private empty() {
    return h('div', { class: 'empty' }, h('div', { class: 'drop' },
      icon('library', 44, 1.25),
      h('div', { class: 'title' }, 'Bring in your photos'),
      h('p', { class: 'muted', style: { margin: '0', maxWidth: '380px' } }, 'JPEG, PNG, HEIC and RAW (Fujifilm, Canon, Nikon, Sony, DNG and more). Everything stays on this device — nothing is uploaded.'),
      h('button', { class: 'btn primary lg', onclick: () => pickFiles() }, icon('plus', 18), 'Import photos'),
      h('span', { class: 'caption hide-phone' }, 'or drop them anywhere')));
  }

  private onTileClick(e: MouseEvent) {
    const t = (e.target as HTMLElement).closest('.tile') as HTMLElement | null;
    if (!t) { if (!store.selecting && !(e.target as HTMLElement).closest('button')) store.select([]); return; }
    const id = t.dataset.id!;
    if (e.shiftKey && this.anchor) {
      const list = store.ordered().map((p) => p.id);
      const a = list.indexOf(this.anchor), b = list.indexOf(id);
      store.select(list.slice(Math.min(a, b), Math.max(a, b) + 1), e.metaKey || e.ctrlKey ? 'add' : 'set');
    } else if (e.metaKey || e.ctrlKey || store.selecting) {
      store.select([id], 'toggle');
      this.anchor = id;
    } else {
      // single click selects; on touch it opens
      if (matchMedia('(pointer: coarse)').matches) { this.onOpen?.(id); return; }
      store.select([id]);
      store.setCurrent(id);
      this.anchor = id;
    }
  }

  paintSelection() {
    this.scroll.querySelectorAll('.tile').forEach((t) => t.classList.toggle('selected', store.selection.has((t as HTMLElement).dataset.id!)));
    const n = store.selection.size;
    const multi = n > 1 || store.selecting;
    this.selectBar.classList.toggle('hidden', !(n > 0 && multi));
    if (n > 0 && multi) {
      const act = (a: string, ic: string, label: string) => { const b = tip(h('button', { class: 'icon-btn' }, icon(ic, 18)), label); b.addEventListener('click', () => this.onBatch?.(a, b)); return b; };
      clear(this.selectBar).append(
        h('span', { class: 'count' }, `${n} selected`),
        stars(0, (r) => this.onBatch?.('rate:' + r), 16),
        act('pick', 'flag', 'Pick (P)'), act('reject', 'ban', 'Reject (X)'), h('div', { class: 'sep-v' }),
        act('paste', 'paste', 'Paste settings'), act('look', 'looks', 'Apply look or preset'), act('edit', 'sliders', 'Edit together (sync)'),
        act('export', 'share', 'Export'), act('delete', 'trash', 'Delete'),
        h('button', { class: 'icon-btn', onclick: () => { store.select([]); store.selecting = false; this.paintBar(); this.paintSelection(); }, 'aria-label': 'Clear selection' }, icon('x', 18)));
    }
    this.paintInfo();
  }

  paintInfo() {
    const on = store.prefs.info;
    this.infoEl.classList.toggle('hidden', !on);
    if (!on) return;
    const id = store.selection.size === 1 ? [...store.selection][0] : store.current;
    const p = id ? store.photos.get(id) : null;
    if (!p) { this.infoEl.replaceChildren(h('p', { class: 'muted' }, store.selection.size > 1 ? `${store.selection.size} photos selected` : 'Select a photo to see its details.')); return; }
    this.infoEl.replaceChildren(...infoView(p));
  }
}

export function infoView(p: Photo): HTMLElement[] {
  const e: Exif = p.exif || {};
  const shutter = e.shutter ? (e.shutter >= 1 ? e.shutter + 's' : '1/' + Math.round(1 / e.shutter) + 's') : '—';
  const row = (k: string, v: any) => (v == null || v === '' ? null : [h('dt', null, k), h('dd', null, String(v))]);
  return [
    h('div', { class: 'title', style: { wordBreak: 'break-all' } }, p.name),
    h('div', { class: 'caption' }, e.taken ? new Date(e.taken).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' }) : ''),
    h('div', { class: 'info-hero' },
      h('div', null, e.iso ? 'ISO ' + e.iso : '—'), h('div', null, e.focal ? Math.round(e.focal) + ' mm' : '—'),
      h('div', null, e.aperture ? 'ƒ/' + (+e.aperture).toFixed(1).replace(/\.0$/, '') : '—'), h('div', null, shutter)),
    h('dl', { class: 'info-grid' },
      row('Camera', [e.make, e.model?.replace(e.make ?? '', '').trim()].filter(Boolean).join(' ')),
      row('Lens', e.lens),
      row('Focal length', e.focal ? `${Math.round(e.focal)} mm${e.focal35 ? ` (${e.focal35} mm equiv.)` : ''}` : null),
      row('Aperture', e.aperture ? 'ƒ/' + (+e.aperture).toFixed(1) : null),
      row('Shutter speed', e.shutter ? shutter : null),
      row('ISO', e.iso),
      row('Taken', e.taken ? new Date(e.taken).toLocaleString() : null),
      row('Size', p.w ? `${p.w} × ${p.h} (${((p.w * p.h) / 1e6).toFixed(1)} MP)` : null),
      row('File', `${p.kind.toUpperCase()} · ${(p.size / 1048576).toFixed(1)} MB`),
      row('Rating', p.rating ? '★'.repeat(p.rating) : 'None'),
      row('Flag', p.flag === 1 ? 'Pick' : p.flag === -1 ? 'Rejected' : 'None'),
      row('Edited', p.edited ? 'Yes' : 'No'),
      row('Imported', new Date(p.added).toLocaleDateString())),
  ];
}

// ---------- importing ----------

export function pickFiles() {
  const input = h('input', { type: 'file', multiple: true, accept: ACCEPT }) as HTMLInputElement;
  input.addEventListener('change', () => { if (input.files?.length) runImport(Array.from(input.files)); });
  input.click();
}

export async function runImport(files: File[]) {
  if (!files.length) return;
  const t = toast(`Importing ${files.length} photo${files.length === 1 ? '' : 's'}…`, { progress: true });
  const added = await importFiles(files, (p) => t.update(p.done / p.total, `Importing ${p.done} of ${p.total}…`));
  const failed = files.length - added.length;
  for (const p of added) store.photos.set(p.id, p);
  await store.load();
  t.done(added.length ? `Imported ${added.length} photo${added.length === 1 ? '' : 's'}${failed ? ` · ${failed} couldn't be read` : ''}` : 'Those files could not be imported.', failed ? 5000 : 2200);
  if (added.length) store.select(added.map((p) => p.id));
  return added;
}
