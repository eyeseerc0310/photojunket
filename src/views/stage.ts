// The photo stage: canvas, zoom/pan, gestures, hold-for-original, split view,
// and the render loop (fast preview while dragging, full quality when still).
import { h, clamp, icon } from '../ui/dom';
import { tip } from '../ui/controls';
import type { Renderer, Source } from '../gl/renderer';
import type { Params } from '../gl/params';
import type { Session } from '../edit/session';
import { outputToSource, apply, inv, frameSize, type M3, type Geo } from '../edit/math';
import { store } from '../state';

export interface ViewRect { x: number; y: number; w: number; h: number }

export interface StageTool {
  /** Return true to take over this pointer (the stage won't pan). */
  down?(e: PointerEvent, p: { x: number; y: number }): boolean;
  move?(e: PointerEvent, p: { x: number; y: number }): void;
  up?(e: PointerEvent, p: { x: number; y: number }): void;
  hover?(p: { x: number; y: number } | null): void;
  /** Redraw overlay after the view changes. */
  layout?(): void;
  cursor?: string;
  /** Show the whole frame (crop tool). */
  fullFrame?: boolean;
  maskShow?: () => number;
}

export class Stage {
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  overlay: HTMLElement;
  renderer: Renderer;
  session: Session | null = null;
  compare: { source: () => Source | null; params: () => Params; geo: () => Geo; label: string } | null = null;
  tool: StageTool | null = null;
  k = 0;            // css px per output px; 0 = fit
  pan = { x: 0, y: 0 };
  split: number | null = null;
  showOriginal = false;
  dragging = false;
  private raf = 0;
  private idleT: any;
  private pending = 1;
  private zoomLabel: HTMLElement;
  private origBadge: HTMLElement;
  private splitEl: HTMLElement;
  private loadingEl: HTMLElement;
  onRendered?: () => void;
  onViewChange?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onSwipe?: (dir: 1 | -1) => void;

  constructor(renderer: Renderer) {
    this.renderer = renderer;
    this.canvas = renderer.canvas as HTMLCanvasElement;
    this.canvas.classList.add('gl');
    this.overlay = h('div', { class: 'overlay' });
    this.origBadge = h('div', { class: 'badge-orig hidden' }, 'Original');
    this.loadingEl = h('div', { class: 'loading hidden' }, h('div', { class: 'col', style: { alignItems: 'center' } }, h('div', { class: 'spinner' }), h('span', { class: 'caption' }, 'Opening…')));
    this.splitEl = h('div', { class: 'split-line hidden' }, h('span', { class: 'lbl l' }, 'Before'), h('span', { class: 'lbl r' }, 'After'));
    this.zoomLabel = h('span', null, 'Fit');
    const zoomPill = h('div', { class: 'zoom-pill material' },
      tip(h('button', { class: 'icon-btn sm', onclick: () => this.zoomBy(1 / 1.5) }, icon('minus', 15)), 'Zoom out'),
      h('button', { class: 'btn plain sm', style: { color: 'var(--text)', padding: '0 4px' }, onclick: () => this.toggle100() }, this.zoomLabel),
      tip(h('button', { class: 'icon-btn sm', onclick: () => this.zoomBy(1.5) }, icon('plus', 15)), 'Zoom in'));
    this.el = h('div', { class: 'stage' }, this.canvas, this.overlay, this.splitEl, this.origBadge, this.loadingEl, zoomPill);
    new ResizeObserver(() => this.resize()).observe(this.el);
    this.gestures();
    this.splitDrag();
  }

  setLoading(on: boolean) { this.loadingEl.classList.toggle('hidden', !on); }

  // ---------- geometry ----------

  get dpr() { return Math.min(devicePixelRatio || 1, 3); }

  displayGeo(s = this.session?.s): Geo | null {
    if (!s) return null;
    return this.tool?.fullFrame ? { ...s.geometry, crop: { x: 0, y: 0, w: 1, h: 1 } } : s.geometry;
  }

  outSize(): { w: number; h: number } {
    const src = this.session?.source;
    const g = this.displayGeo();
    if (!src || !g) return { w: 1, h: 1 };
    const fs = frameSize(src.w, src.h, g.rot90);
    return { w: g.crop.w * fs.w, h: g.crop.h * fs.h };
  }

  area(): ViewRect {
    const r = this.el.getBoundingClientRect();
    const phone = matchMedia('(max-width: 760px), (orientation: portrait) and (max-width: 1024px)').matches;
    let bottom = 0;
    if (phone) {
      const insp = document.querySelector('.inspector') as HTMLElement | null;
      if (insp && !insp.classList.contains('collapsed')) bottom = insp.getBoundingClientRect().height + 56;
      else bottom = 56 + 26;
    }
    const pad = this.tool?.fullFrame ? 36 : phone ? 12 : 28;
    return { x: pad, y: pad, w: Math.max(10, r.width - pad * 2), h: Math.max(10, r.height - bottom - pad * 2) };
  }

  fitK() {
    const a = this.area(), o = this.outSize();
    return Math.min(a.w / o.w, a.h / o.h);
  }

  /** Where the whole output image sits, in css px relative to the stage. */
  view(half?: 0 | 1): ViewRect {
    const o = this.outSize();
    let a = this.area();
    if (this.compare && half != null) {
      a = { x: a.x + (half * (a.w + 12)) / 2, y: a.y, w: (a.w - 12) / 2, h: a.h };
    }
    const fit = Math.min(a.w / o.w, a.h / o.h);
    const k = this.k || fit;
    const kk = this.compare && half != null ? (this.k ? this.k : fit) : k;
    const w = o.w * kk, hh = o.h * kk;
    return { x: a.x + (a.w - w) / 2 + this.pan.x, y: a.y + (a.h - hh) / 2 + this.pan.y, w, h: hh };
  }

  /** View of another photo in the left half (compare). */
  viewFor(half: 0 | 1, src: Source, g: Geo): ViewRect {
    const fs = frameSize(src.w, src.h, g.rot90);
    const o = { w: g.crop.w * fs.w, h: g.crop.h * fs.h };
    const a0 = this.area();
    const a = { x: a0.x + (half * (a0.w + 12)) / 2, y: a0.y, w: (a0.w - 12) / 2, h: a0.h };
    const same = src === this.session?.source;
    const fit = Math.min(a.w / o.w, a.h / o.h);
    const k = same && this.k ? this.k : fit;
    const w = o.w * k, hh = o.h * k;
    const pan = same ? this.pan : { x: 0, y: 0 };
    return { x: a.x + (a.w - w) / 2 + pan.x, y: a.y + (a.h - hh) / 2 + pan.y, w, h: hh };
  }

  matrix(): M3 | null {
    const src = this.session?.source, g = this.displayGeo();
    if (!src || !g) return null;
    return outputToSource(src.w, src.h, g);
  }

  /** Stage css px → source uv. */
  toSource(x: number, y: number): [number, number] | null {
    const M = this.matrix();
    if (!M) return null;
    const v = this.view();
    return apply(M, (x - v.x) / v.w, (y - v.y) / v.h);
  }
  /** Source uv → stage css px. */
  toScreen(u: number, v: number): [number, number] {
    const M = this.matrix();
    if (!M) return [0, 0];
    const vr = this.view();
    const [ox, oy] = apply(inv(M), u, v);
    return [vr.x + ox * vr.w, vr.y + oy * vr.h];
  }
  /** Css px per source pixel (approx.). */
  pxPerSource() { const v = this.view(); return v.w / this.outSize().w; }

  local(e: { clientX: number; clientY: number }) {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  // ---------- zoom ----------

  setZoom(k: number, at?: { x: number; y: number }) {
    const fit = this.fitK();
    const max = Math.max(fit * 1.01, 8 / this.dpr);
    const nk = clamp(k, fit, max);
    const v0 = this.view();
    const p = at ?? { x: v0.x + v0.w / 2, y: v0.y + v0.h / 2 };
    const fx = (p.x - v0.x) / v0.w, fy = (p.y - v0.y) / v0.h;
    this.k = Math.abs(nk - fit) < 1e-6 ? 0 : nk;
    if (!this.k) this.pan = { x: 0, y: 0 };
    else {
      this.pan = { x: 0, y: 0 };
      const v1 = this.view();
      this.pan = { x: p.x - (v1.x + fx * v1.w), y: p.y - (v1.y + fy * v1.h) };
    }
    this.clampPan();
    this.changed();
  }
  zoomBy(f: number, at?: { x: number; y: number }) { this.setZoom((this.k || this.fitK()) * f, at); }
  fit() { this.k = 0; this.pan = { x: 0, y: 0 }; this.changed(); }
  toggle100(at?: { x: number; y: number }) {
    const one = 1 / this.dpr;
    if (this.k && Math.abs(this.k - one) < 1e-6) this.fit(); else this.setZoom(one, at);
  }
  private clampPan() {
    if (!this.k) { this.pan = { x: 0, y: 0 }; return; }
    const a = this.area();
    const o = this.outSize();
    const w = o.w * this.k, hh = o.h * this.k;
    const mx = Math.max(0, (w - a.w) / 2 + 40), my = Math.max(0, (hh - a.h) / 2 + 40);
    this.pan.x = clamp(this.pan.x, -mx, mx);
    this.pan.y = clamp(this.pan.y, -my, my);
  }
  private changed() {
    const fit = this.fitK();
    const k = this.k || fit;
    this.zoomLabel.textContent = this.k ? Math.round(k * this.dpr * 100) + '%' : 'Fit';
    this.layoutOverlay();
    this.onViewChange?.();
    this.draw(this.dragging ? 0.5 : 1);
  }

  layoutOverlay() {
    this.tool?.layout?.();
    if (this.split != null && !this.compare) {
      const v = this.view();
      this.splitEl.classList.remove('hidden');
      this.splitEl.style.left = v.x + v.w * this.split + 'px';
      this.splitEl.style.top = Math.max(0, v.y) + 'px';
      this.splitEl.style.bottom = 'auto';
      this.splitEl.style.height = Math.min(v.h, this.el.clientHeight) + 'px';
    } else this.splitEl.classList.add('hidden');
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * this.dpr)), hh = Math.max(1, Math.round(r.height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== hh) { this.canvas.width = w; this.canvas.height = hh; }
    this.clampPan();
    this.changed();
  }

  // ---------- rendering ----------

  draw(quality = 1) {
    this.pending = Math.min(this.pending, quality);
    if (quality < 1) {
      clearTimeout(this.idleT);
      this.idleT = setTimeout(() => this.draw(1), 220);
    }
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const q = this.pending;
      this.pending = 1;
      this.renderNow(q);
    });
  }

  bg(): [number, number, number] {
    const c = getComputedStyle(this.el).backgroundColor;
    const m = c.match(/\d+(\.\d+)?/g);
    return m ? [+m[0] / 255, +m[1] / 255, +m[2] / 255] : [0, 0, 0];
  }

  renderNow(quality = 1) {
    const r = this.renderer, s = this.session;
    if (!s?.source) {
      const gl = r.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const [br, bgc, bb] = this.bg();
      gl.clearColor(br, bgc, bb, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }
    const d = this.dpr, bg = this.bg();
    const T = { fb: null, w: this.canvas.width, h: this.canvas.height };
    const scaled = (v: ViewRect) => ({ x: v.x * d, y: v.y * d, w: v.w * d, h: v.h * d });
    const maskShow = this.tool?.maskShow?.() ?? -1;
    if (this.compare) {
      const half = Math.round(T.w / 2);
      const c = this.compare, cs = c.source();
      if (cs) r.render({ source: cs, params: c.params(), geo: c.geo(), view: scaled(this.viewFor(0, cs, c.geo())), target: T, clip: { x: 0, y: 0, w: half, h: T.h }, quality, bg });
      r.render({ source: s.source, params: s.params(), geo: this.displayGeo()!, view: scaled(this.view(1)), target: T, clip: { x: half, y: 0, w: T.w - half, h: T.h }, quality, bg, clipWarn: store.prefs.clip });
    } else {
      r.render({
        source: s.source, params: s.params(), geo: this.showOriginal ? { ...s.s.geometry, rot90: s.s.geometry.rot90, crop: s.s.geometry.crop } : this.displayGeo()!,
        view: scaled(this.view()), target: T, quality, bg,
        before: this.showOriginal ? 'all' : this.split != null ? 'split' : 'none', split: this.split ?? 0.5,
        clipWarn: store.prefs.clip && !this.showOriginal, maskShow,
      });
    }
    if (quality >= 1) this.onRendered?.();
  }

  // ---------- gestures ----------

  private gestures() {
    const el = this.el;
    const pts = new Map<number, { x: number; y: number; x0: number; y0: number; t: number }>();
    let mode: 'none' | 'pan' | 'pinch' | 'tool' | 'hold' = 'none';
    let holdT: any;
    let pinch0 = { d: 0, k: 0, cx: 0, cy: 0, px: 0, py: 0 };
    let lastTap = 0, lastTapPos = { x: 0, y: 0 };
    let maxTouches = 0, multiStart = 0, moved = false;
    let swipe0: { x: number; y: number; t: number } | null = null;

    el.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('.zoom-pill, .split-line, button, .crop-rect, .pin')) return;
      const p = this.local(e);
      pts.set(e.pointerId, { ...p, x0: p.x, y0: p.y, t: performance.now() });
      el.setPointerCapture(e.pointerId);
      maxTouches = Math.max(maxTouches, pts.size);
      if (pts.size === 1) { moved = false; multiStart = performance.now(); swipe0 = { ...p, t: performance.now() }; }
      if (pts.size === 2) {
        clearTimeout(holdT);
        if (mode === 'hold') { this.showOriginal = false; this.origBadge.classList.add('hidden'); }
        if (mode === 'tool') this.tool?.up?.(e, p);
        const [a, b] = [...pts.values()];
        pinch0 = { d: Math.hypot(a.x - b.x, a.y - b.y), k: this.k || this.fitK(), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, px: this.pan.x, py: this.pan.y };
        mode = 'pinch';
        this.dragging = true;
        return;
      }
      if (pts.size > 2) return;
      if (this.tool?.down?.(e, p)) { mode = 'tool'; return; }
      mode = 'none';
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      holdT = setTimeout(() => {
        if (mode === 'none' && !moved) {
          mode = 'hold';
          this.showOriginal = true;
          this.origBadge.classList.remove('hidden');
          this.draw();
        }
      }, 320);
    });
    el.addEventListener('pointermove', (e) => {
      const p = this.local(e);
      const t = pts.get(e.pointerId);
      if (!t) { this.tool?.hover?.(p); return; }
      const dx = p.x - t.x, dy = p.y - t.y;
      t.x = p.x; t.y = p.y;
      if (Math.hypot(p.x - t.x0, p.y - t.y0) > 6) moved = true;
      if (mode === 'tool') { this.tool?.move?.(e, p); return; }
      if (mode === 'pinch' && pts.size >= 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        const fit = this.fitK();
        const nk = clamp(pinch0.k * (d / Math.max(1, pinch0.d)), fit * 0.85, 8 / this.dpr);
        // zoom around the pinch centre, and follow it as it moves
        const v0k = pinch0.k;
        const a0 = this.area(), o = this.outSize();
        const base = (k: number) => ({ x: a0.x + (a0.w - o.w * k) / 2, y: a0.y + (a0.h - o.h * k) / 2 });
        const b0 = base(v0k), b1 = base(nk);
        const fx = (pinch0.cx - (b0.x + pinch0.px)) / (o.w * v0k), fy = (pinch0.cy - (b0.y + pinch0.py)) / (o.h * v0k);
        this.k = nk;
        this.pan = { x: cx - (b1.x + fx * o.w * nk), y: cy - (b1.y + fy * o.h * nk) };
        this.changed();
        return;
      }
      if (mode === 'none' && moved) { clearTimeout(holdT); mode = this.k ? 'pan' : 'none'; this.dragging = !!this.k; }
      if (mode === 'pan') { this.pan.x += dx; this.pan.y += dy; this.clampPan(); this.changed(); }
    });
    const up = (e: PointerEvent) => {
      const t = pts.get(e.pointerId);
      if (!t) return;
      const p = this.local(e);
      pts.delete(e.pointerId);
      clearTimeout(holdT);
      if (mode === 'tool') { this.tool?.up?.(e, p); if (!pts.size) mode = 'none'; }
      if (mode === 'hold') { this.showOriginal = false; this.origBadge.classList.add('hidden'); this.draw(); }
      if (pts.size === 0) {
        const quick = performance.now() - multiStart < 260;
        if (quick && !moved && maxTouches === 2) this.onUndo?.();
        else if (quick && !moved && maxTouches === 3) this.onRedo?.();
        else if (mode === 'none' && !moved && maxTouches === 1 && e.pointerType !== 'mouse' || (mode === 'none' && !moved && e.pointerType === 'mouse' && e.detail === 2)) {
          const now = performance.now();
          if (e.pointerType === 'mouse' || (now - lastTap < 300 && Math.hypot(p.x - lastTapPos.x, p.y - lastTapPos.y) < 30)) {
            if (this.k) this.fit(); else this.toggle100(p);
            lastTap = 0;
          } else { lastTap = now; lastTapPos = p; }
        }
        if (mode === 'none' && moved && !this.k && swipe0 && maxTouches === 1 && e.pointerType !== 'mouse' && !this.tool?.down) {
          const dx = p.x - swipe0.x, dt = performance.now() - swipe0.t;
          if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(p.y - swipe0.y) * 1.5 && dt < 600) this.onSwipe?.(dx < 0 ? 1 : -1);
        }
        if (mode === 'pinch' && this.k && this.k <= this.fitK() * 1.02) this.fit();
        mode = 'none';
        maxTouches = 0;
        if (this.dragging) { this.dragging = false; this.draw(1); }
      } else if (mode === 'pinch' && pts.size === 1) {
        mode = 'pan';
      }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', (e) => { if (!pts.size && e.pointerType === 'mouse') this.tool?.hover?.(null); });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = this.local(e);
      if (e.ctrlKey || e.metaKey || !this.k) {
        // pinch on trackpads arrives as ctrl+wheel
        this.dragging = true;
        this.zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), p);
        clearTimeout(holdT);
        holdT = setTimeout(() => { this.dragging = false; this.draw(1); }, 150);
      } else {
        this.pan.x -= e.deltaX; this.pan.y -= e.deltaY; this.clampPan(); this.changed();
      }
    }, { passive: false });
  }

  private splitDrag() {
    let on = false;
    this.splitEl.addEventListener('pointerdown', (e) => { on = true; this.splitEl.setPointerCapture(e.pointerId); e.stopPropagation(); });
    this.splitEl.addEventListener('pointermove', (e) => {
      if (!on) return;
      const v = this.view(), p = this.local(e);
      this.split = clamp((p.x - v.x) / v.w, 0, 1);
      this.layoutOverlay();
      this.draw();
    });
    this.splitEl.addEventListener('pointerup', () => { on = false; });
  }

  holdOriginal(on: boolean) {
    this.showOriginal = on;
    this.origBadge.classList.toggle('hidden', !on);
    this.draw();
  }
}
