// The editor: filmstrip, stage, inspector (tabs on the right, or a bottom
// sheet on phones), compare, histogram, live thumbnails and sync.
import { h, icon, debounce, isPhoneLayout } from '../ui/dom';
import { segmented, menu, toast } from '../ui/controls';
import { store, sidebarOpen, toggleSidebar } from '../state';
import { Session } from '../edit/session';
import { Stage, type StageTool } from './stage';
import type { Renderer } from '../gl/renderer';
import type { Ctx } from './ctx';
import { adjustPanel } from './panels/adjust';
import { looksPanel } from './panels/looks';
import { cropPanel } from './panels/crop';
import { masksPanel } from './panels/masks';
import { healPanel } from './panels/heal';
import { historyPanel } from './panels/history';
import { renderSmall, editedThumb } from './thumbs';
import { computeHistogram } from './widgets';
import { normalize, GROUPS, pickGroup, applyGroups, isEdited, type Settings, type Group } from '../edit/settings';
import { prepare } from '../gl/params';
import { resolveLook, infoFor } from '../edit/session';
import { pickPhoto } from './picker';
import { tileFor } from './library';

export type ToolId = 'adjust' | 'looks' | 'crop' | 'masks' | 'heal' | 'history';
export const TOOLS: { id: ToolId; label: string; icon: string; key: string }[] = [
  { id: 'adjust', label: 'Adjust', icon: 'sliders', key: 'A' },
  { id: 'looks', label: 'Looks', icon: 'looks', key: 'L' },
  { id: 'crop', label: 'Crop', icon: 'crop', key: 'C' },
  { id: 'masks', label: 'Masks', icon: 'layers', key: 'M' },
  { id: 'heal', label: 'Retouch', icon: 'heal', key: 'H' },
  { id: 'history', label: 'History', icon: 'history', key: 'Y' },
];

interface Panel { el: HTMLElement; tool?: StageTool; overlay?: HTMLElement; cleanup?: () => void; onEdit?: () => void; key?: (e: KeyboardEvent) => boolean; histo?: { draw: (b: Uint32Array[]) => void } }

export class Editor {
  el: HTMLElement;
  stage: Stage;
  renderer: Renderer;
  session: Session | null = null;
  tool: ToolId = (localStorage.getItem('pj.tool') as ToolId) || 'adjust';
  private film: HTMLElement;
  private filmGrid: HTMLElement;
  private insp: HTMLElement;
  private inspBody: HTMLElement;
  private toolBar: HTMLElement;
  private tabs: ReturnType<typeof segmented<ToolId>>;
  private panel: Panel | null = null;
  private ctx: Ctx | null = null;
  private compareOther: Session | null = null;
  syncOn = false;
  onChange?: () => void;

  constructor(renderer: Renderer) {
    this.renderer = renderer;
    this.stage = new Stage(renderer);
    this.stage.onUndo = () => this.session?.undo();
    this.stage.onRedo = () => this.session?.redo();
    this.stage.onSwipe = (d) => this.step(d);
    this.stage.onRendered = debounce(() => this.histogram(), 120);
    this.stage.onViewChange = () => this.panel?.tool?.layout?.();

    this.filmGrid = h('div', { class: 'grid' });
    this.film = h('aside', { class: 'filmstrip scroll material' + (sidebarOpen() ? '' : ' closed') }, this.filmGrid);
    this.tabs = segmented(TOOLS.map((t) => ({ id: t.id, icon: t.icon, title: `${t.label} (${t.key})` })), this.tool, (v) => this.openTool(v), 'icons');
    this.inspBody = h('div', { class: 'insp-body scroll' });
    const grip = h('div', { class: 'sheet-grip', 'aria-label': 'Drag to resize' });
    this.insp = h('aside', { class: 'inspector material' }, grip, h('div', { class: 'insp-tabs' }, this.tabs.el), this.inspBody);
    this.toolBar = h('nav', { class: 'tool-bar material hairline-t' }, ...TOOLS.map((t) => {
      const b = h('button', { 'data-id': t.id }, icon(t.icon, 22), t.label);
      b.addEventListener('click', () => {
        if (this.tool === t.id && !this.insp.classList.contains('collapsed')) this.setSheet(false);
        else { this.setSheet(true); this.openTool(t.id); }
      });
      return b;
    }));
    this.el = h('div', { class: 'editor' }, this.film, this.stage.el, this.insp, this.toolBar);
    this.sheetGestures(grip);
    store.on('photo', (id) => { const t = this.filmGrid.querySelector(`[data-id="${id}"]`); if (t) t.replaceWith(this.filmTile(store.photos.get(id)!)); });
    store.on('photos', () => this.paintFilm());
    store.on('prefs', () => this.film.classList.toggle('closed', !sidebarOpen()));
  }

  // ---------- phone bottom sheet ----------

  private setSheet(open: boolean) {
    this.insp.classList.toggle('collapsed', !open);
    this.el.classList.toggle('sheet-collapsed', !open);
    setTimeout(() => this.stage.resize(), 280);
  }
  private sheetGestures(grip: HTMLElement) {
    let y0 = 0, h0 = 0, on = false, moved = false;
    grip.addEventListener('pointerdown', (e) => { on = true; moved = false; y0 = e.clientY; h0 = this.insp.getBoundingClientRect().height; grip.setPointerCapture(e.pointerId); this.insp.classList.add('dragging'); });
    grip.addEventListener('pointermove', (e) => {
      if (!on) return;
      const dy = e.clientY - y0;
      if (Math.abs(dy) > 4) moved = true;
      if (this.insp.classList.contains('collapsed')) return;
      const nh = Math.max(120, Math.min(innerHeight * 0.8, h0 - dy));
      this.insp.style.setProperty('--sheet-h', nh + 'px');
      document.documentElement.style.setProperty('--sheet-h', nh + 'px');
    });
    grip.addEventListener('pointerup', (e) => {
      on = false; this.insp.classList.remove('dragging');
      const dy = e.clientY - y0;
      if (!moved) this.setSheet(this.insp.classList.contains('collapsed'));
      else if (dy > 80 && h0 - dy < 160) { this.setSheet(false); this.insp.style.removeProperty('--sheet-h'); document.documentElement.style.removeProperty('--sheet-h'); }
      else if (this.insp.classList.contains('collapsed') && dy < -30) this.setSheet(true);
      this.stage.resize();
    });
  }

  // ---------- filmstrip ----------

  private filmTile(p: any) {
    const t = tileFor(p, { compact: true });
    t.classList.toggle('current', p.id === store.current);
    t.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) { store.select([p.id], 'toggle'); return; }
      this.open(p.id);
      if (isPhoneLayout() && store.prefs.sidebarPhone) toggleSidebar();
    });
    return t;
  }
  paintFilm() {
    this.filmGrid.replaceChildren(...store.ordered().map((p) => this.filmTile(p)));
  }

  // ---------- opening photos ----------

  async open(id: string) {
    const p = store.photos.get(id);
    if (!p) return;
    if (this.session?.photo.id === id) return;
    await this.close();
    store.setCurrent(id);
    this.filmGrid.querySelectorAll('.tile').forEach((t) => t.classList.toggle('current', (t as HTMLElement).dataset.id === id));
    this.filmGrid.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
    const s = new Session(p, this.renderer);
    this.session = s;
    this.stage.session = s;
    this.stage.k = 0; this.stage.pan = { x: 0, y: 0 }; this.stage.split = null;
    this.stage.setLoading(true);
    this.stage.draw();
    s.on('change', ({ live }) => this.changed(live));
    s.on('history', () => this.onChange?.());
    s.on('error', (m) => { this.stage.setLoading(false); toast('Could not open this photo: ' + m, { ms: 6000 }); });
    s.onSaved = debounce(() => this.updateThumb(), 1200);
    s.onCommit = (a, b) => this.sync(a, b);
    s.on('loaded', () => {
      if (this.session !== s) return;
      this.stage.setLoading(false);
      this.stage.resize();
      this.openTool(this.tool, true);
      this.onChange?.();
    });
    this.onChange?.();
    const maxDim = Math.min(this.renderer.maxTex, matchMedia('(pointer: coarse)').matches ? 6144 : 8192);
    await s.load(maxDim);
  }

  async close() {
    const s = this.session;
    if (!s) return;
    this.panel?.cleanup?.();
    this.panel = null;
    this.compareOff();
    await s.saveNow();
    if (s.thumbDirty) await this.updateThumb(s);
    s.dispose();
    this.session = null;
    this.stage.session = null;
    this.stage.tool = null;
    this.stage.overlay.replaceChildren();
    this.inspBody.replaceChildren();
  }

  step(d: 1 | -1) {
    const list = store.ordered();
    const i = list.findIndex((p) => p.id === this.session?.photo.id);
    const n = list[i + d];
    if (n) this.open(n.id);
  }

  // ---------- tools ----------

  openTool(id: ToolId, force = false) {
    if (!this.session?.source) { this.tool = id; this.tabs.set(id); return; }
    if (this.tool === id && this.panel && !force) return;
    this.panel?.cleanup?.();
    this.tool = id;
    localStorage.setItem('pj.tool', id);
    this.tabs.set(id);
    this.toolBar.querySelectorAll('button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.id === id));
    const ctx: Ctx = {
      session: this.session, stage: this.stage, renderer: this.renderer, binds: [],
      setTool: (t) => this.setStageTool(t ?? this.panel?.tool ?? null),
      openTool: (t) => this.openTool(t as ToolId),
    };
    this.ctx = ctx;
    let p: Panel;
    switch (id) {
      case 'adjust': p = adjustPanel(ctx); break;
      case 'looks': p = looksPanel(ctx); break;
      case 'crop': p = cropPanel(ctx); break;
      case 'masks': p = masksPanel(ctx); break;
      case 'heal': p = healPanel(ctx); break;
      case 'history': p = historyPanel(ctx, (sid) => this.compareSnapshot(sid)); break;
    }
    this.panel = p;
    this.inspBody.replaceChildren(p.el);
    this.inspBody.scrollTop = 0;
    this.stage.overlay.replaceChildren(...(p.overlay ? [p.overlay] : []));
    if (this.stage.compare && (id === 'crop' || id === 'masks' || id === 'heal')) this.compareOff();
    this.setStageTool(p.tool ?? null);
    ctx.binds.forEach((f) => f());
    this.stage.resize();
    this.histogram();
  }

  private setStageTool(t: StageTool | null) {
    this.stage.tool = t;
    this.stage.el.style.cursor = t?.cursor ?? '';
    this.stage.resize();
  }

  private changed(live: boolean) {
    const s = this.session;
    if (!s) return;
    if (!live) {
      this.ctx?.binds.forEach((f) => f());
      this.panel?.onEdit?.();
      s.syncMasks().then(() => this.stage.draw(1));
      this.panel?.tool?.layout?.();
      this.onChange?.();
    }
    this.stage.draw(live ? 0.5 : 1);
  }

  // ---------- histogram & thumbnails ----------

  private histogram() {
    const s = this.session;
    if (!s?.source || !this.panel?.histo) return;
    const img = renderSmall(this.renderer, s.source, s.params(), s.s.geometry, 200, 140, false);
    const { bins } = computeHistogram(new Uint8Array(img.data.buffer));
    this.panel.histo.draw(bins);
  }

  private async updateThumb(s = this.session) {
    if (!s?.source || !s.thumbDirty) return;
    s.thumbDirty = false;
    const blob = await editedThumb(this.renderer, s.source, s.params(), s.s.geometry);
    await store.setThumb(s.photo.id, blob);
  }

  // ---------- compare ----------

  compareMenu(anchor: Element) {
    const s = this.session;
    if (!s) return;
    menu(anchor, [
      { label: 'Before / after split', icon: 'compare', checked: this.stage.split != null, onClick: () => this.toggleSplit() },
      { sep: true },
      { heading: 'Side by side' },
      { label: 'With the original', icon: 'image', onClick: () => this.compareWith('Original', () => s.source, () => prepare(normalize(null), s.info(), null), () => s.s.geometry) },
      ...(s.photo.snapshots ?? []).map((sn) => ({ label: 'With “' + sn.name + '”', icon: 'bookmark', onClick: () => this.compareSnapshot(sn.id) })),
      { label: 'With another photo…', icon: 'library', onClick: () => this.compareOtherPhoto() },
      ...(this.stage.compare ? [{ sep: true }, { label: 'Stop comparing', icon: 'x', onClick: () => this.compareOff() }] : []),
    ], 'end');
  }

  toggleSplit() {
    this.compareOff();
    this.stage.split = this.stage.split == null ? 0.5 : null;
    this.stage.layoutOverlay();
    this.stage.draw();
    this.onChange?.();
  }

  private compareWith(label: string, source: () => any, params: () => any, geo: () => any) {
    this.stage.split = null;
    this.stage.compare = { source, params, geo, label };
    if (this.tool === 'crop' || this.tool === 'masks' || this.tool === 'heal') this.openTool('adjust');
    this.showCompareLabels(label);
    this.stage.resize();
    this.onChange?.();
  }

  private compareSnapshot(id: string) {
    const s = this.session;
    const sn = s?.photo.snapshots.find((x) => x.id === id);
    if (!s || !sn) return;
    const st = normalize(sn.settings);
    this.compareWith(sn.name, () => s.source, () => prepare(st, s.info(), resolveLook(st)), () => st.geometry);
  }

  private async compareOtherPhoto() {
    const s = this.session;
    if (!s) return;
    const id = await pickPhoto('Compare with…', s.photo.id);
    if (!id) return;
    const p = store.photos.get(id)!;
    this.compareOff();
    const o = new Session(p, this.renderer);
    this.compareOther = o;
    this.compareWith(p.name, () => o.source, () => o.params(), () => o.s.geometry);
    o.on('loaded', () => this.stage.draw());
    await o.load(4096);
  }

  compareOff() {
    if (!this.stage.compare) return;
    this.stage.compare = null;
    this.compareOther?.dispose();
    this.compareOther = null;
    this.stage.el.querySelector('.compare-labels')?.remove();
    this.stage.el.querySelector('.compare-divider')?.remove();
    this.stage.resize();
    this.onChange?.();
  }

  private showCompareLabels(left: string) {
    this.stage.el.querySelector('.compare-labels')?.remove();
    this.stage.el.querySelector('.compare-divider')?.remove();
    const off = h('button', { class: 'icon-btn sm', style: { color: '#fff', marginLeft: '4px', verticalAlign: 'middle', width: '22px', height: '22px' }, onclick: () => this.compareOff() }, icon('x', 13));
    this.stage.el.append(h('div', { class: 'compare-divider' }),
      h('div', { class: 'compare-labels' }, h('div', null, h('span', null, left)), h('div', null, h('span', null, 'Current', off))));
  }

  // ---------- sync edits across a selection ----------

  private async sync(prev: Settings, next: Settings) {
    if (!this.syncOn || !this.session) return;
    const others = [...store.selection].filter((id) => id !== this.session!.photo.id);
    if (!others.length) return;
    const changed = GROUPS.map((g) => g.id).filter((g) => g !== 'masks' && g !== 'heal' && JSON.stringify(pickGroup(prev, g)) !== JSON.stringify(pickGroup(next, g))) as Group[];
    if (!changed.length) return;
    for (const id of others) {
      const p = store.photos.get(id);
      if (!p) continue;
      const s2 = applyGroups(normalize(p.edit), next, changed);
      await store.update(id, { edit: s2, edited: isEdited(s2) });
    }
    queueThumbs(others, this.renderer);
  }

  key(e: KeyboardEvent) { return this.panel?.key?.(e) ?? false; }
  get ctxInfo() { return this.session ? infoFor(this.session.photo, this.session.source ?? undefined) : null; }
}

// ---------- background thumbnail refresh (after batch changes) ----------

const thumbQueue: string[] = [];
let thumbBusy = false;
export function queueThumbs(ids: string[], r: Renderer) {
  for (const id of ids) if (!thumbQueue.includes(id)) thumbQueue.push(id);
  if (thumbBusy) return;
  thumbBusy = true;
  (async () => {
    while (thumbQueue.length) {
      const id = thumbQueue.shift()!;
      const p = store.photos.get(id);
      if (!p) continue;
      try {
        const s = new Session(p, r);
        const { decodeForEdit } = await import('../import/images');
        const d = await decodeForEdit(p, 2048, true);
        s.source = d.kind === 'bitmap' ? r.sourceFromImage(p.id + ':t', d.bitmap) : r.sourceFromLinear(p.id + ':t', d.w, d.h, d.data);
        if (d.kind === 'bitmap') d.bitmap.close();
        s.masks.setSize(s.source.w, s.source.h);
        await s.syncMasks();
        const blob = await editedThumb(r, s.source, s.params(), s.s.geometry);
        await store.setThumb(id, blob);
        s.dispose();
      } catch (e) { console.warn('thumb', e); }
      await new Promise((res) => setTimeout(res, 30));
    }
    thumbBusy = false;
  })();
}
