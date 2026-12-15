// Retouch: heal (blends texture and colour) or clone. Tap a spot, or brush
// over a longer blemish; the source is chosen automatically and can be dragged.
import { h, icon } from '../../ui/dom';
import { section, slider, segmented, toast } from '../../ui/controls';
import type { HealSpot, Settings } from '../../edit/settings';
import { defaultSettings } from '../../edit/settings';
import type { Ctx } from '../ctx';
import type { StageTool } from '../stage';

const prefs = { size: 0.025, feather: 0.5, mode: 'heal' as 'heal' | 'clone' };

/** Look around the spot for a patch whose surroundings match best. */
function findSource(ctx: Ctx, x: number, y: number, r: number): [number, number] {
  const src = ctx.session.source!;
  const px = analysis(ctx);
  const W = px.w, H = px.h, d = px.data;
  const L = Math.max(src.w, src.h);
  const rp = Math.max(2, (r * L * W) / src.w);
  const cx = x * W, cy = y * H;
  const ring = (ox: number, oy: number) => {
    const out: number[] = [];
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      for (const f of [1.15, 1.6]) {
        const sx = Math.round(ox + Math.cos(a) * rp * f), sy = Math.round(oy + Math.sin(a) * rp * f);
        if (sx < 0 || sy < 0 || sx >= W || sy >= H) { out.push(NaN, NaN, NaN); continue; }
        const i = (sy * W + sx) * 4;
        out.push(d[i], d[i + 1], d[i + 2]);
      }
    }
    return out;
  };
  const target = ring(cx, cy);
  let best: [number, number] = [x + (2.4 * rp) / W, y], bestE = Infinity;
  for (const dist of [2.3, 3, 4, 5.5]) for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    const ox = cx + Math.cos(a) * rp * dist, oy = cy + Math.sin(a) * rp * dist;
    if (ox < rp || oy < rp || ox > W - rp || oy > H - rp) continue;
    const c = ring(ox, oy);
    let e = 0, n = 0;
    for (let i = 0; i < c.length; i++) if (!isNaN(c[i]) && !isNaN(target[i])) { e += (c[i] - target[i]) ** 2; n++; }
    if (!n) continue;
    e = e / n + dist * 6;
    if (e < bestE) { bestE = e; best = [ox / W, oy / H]; }
  }
  return best;
}

let cache: { id: string; px: { w: number; h: number; data: Uint8Array } } | null = null;
function analysis(ctx: Ctx) {
  const src = ctx.session.source!;
  if (cache?.id !== src.id) {
    const p = ctx.session.params({ ...defaultSettings(), heal: [] });
    cache = { id: src.id, px: ctx.renderer.analysisPixels(src, p, 1024, false) };
  }
  return cache.px;
}

export function healPanel(ctx: Ctx) {
  const S = () => ctx.session.s;
  let selected = -1;
  const mode = segmented([{ id: 'heal', label: 'Heal', icon: 'heal' }, { id: 'clone', label: 'Clone', icon: 'copy' }], prefs.mode, (v) => {
    prefs.mode = v as any;
    if (selected >= 0) ctx.session.edit((s) => { s.heal[selected].mode = prefs.mode; }, 'Retouch: ' + v);
  }, 'block');
  const size = slider({ label: 'Size', min: 0.004, max: 0.15, step: 0.001, value: prefs.size, fmt: (v) => (v * 100).toFixed(1) + '%', onInput: (v) => { prefs.size = v; cursorSize(); }, onCommit: (v) => { if (selected >= 0) ctx.session.edit((s) => { s.heal[selected].r = v / 2; }, 'Retouch size'); } });
  const feather = slider({ label: 'Feather', min: 0, max: 1, step: 0.01, value: prefs.feather, fmt: (v) => Math.round(v * 100) + '', onInput: (v) => { prefs.feather = v; }, onCommit: (v) => { if (selected >= 0) ctx.session.edit((s) => { s.heal[selected].feather = v; }, 'Retouch feather'); } });
  const count = h('span', { class: 'caption' });
  const del = h('button', { class: 'btn sm', onclick: () => { if (selected >= 0) { ctx.session.edit((s) => { s.heal.splice(selected, 1); }, 'Remove spot'); selected = -1; } } }, icon('trash', 14), 'Remove spot');
  const clearAll = h('button', { class: 'btn plain sm', onclick: () => { ctx.session.edit((s) => { s.heal = []; }, 'Clear retouching'); selected = -1; } }, 'Clear all');
  const paint = () => {
    count.textContent = S().heal.length ? S().heal.length + ' spot' + (S().heal.length === 1 ? '' : 's') : 'No spots yet';
    del.disabled = selected < 0 || selected >= S().heal.length;
    clearAll.disabled = !S().heal.length;
    layout();
  };
  ctx.binds.push(paint);

  const el = h('div', null,
    section({ id: 'heal', title: 'Retouch', body: [
      h('p', { class: 'tool-hint', style: { margin: '0 0 8px' } }, 'Tap a dust spot or blemish, or brush over a longer one. Heal blends in the surrounding texture and colour; Clone copies exactly. Drag the dashed circle to pick a different source.'),
      mode.el, size.el, feather.el,
      h('div', { class: 'row', style: { marginTop: '8px' } }, count, h('span', { class: 'grow' }), del, clearAll),
    ] }).el,
  );

  // ---------- overlay ----------
  const ov = h('div', { class: 'crop-layer' });
  const cursor = h('div', { class: 'brush-cursor hidden' });
  ov.appendChild(cursor);
  let marks: HTMLElement[] = [];
  const cursorSize = () => {
    if (!ctx.session.source) return;
    const d = prefs.size * Math.max(ctx.session.source.w, ctx.session.source.h) * ctx.stage.pxPerSource();
    cursor.style.width = cursor.style.height = d + 'px';
  };
  const layout = () => {
    marks.forEach((m) => m.remove()); marks = [];
    const src = ctx.session.source;
    if (!src) return;
    const k = ctx.stage.pxPerSource() * Math.max(src.w, src.h);
    S().heal.forEach((sp, i) => {
      const [x, y] = ctx.stage.toScreen(sp.x, sp.y);
      const ring = h('div', { class: 'heal-ring', style: { left: x + 'px', top: y + 'px', width: sp.r * 2 * k + 'px', height: sp.r * 2 * k + 'px', opacity: i === selected ? '1' : '0.55', pointerEvents: 'auto' } });
      ring.addEventListener('pointerdown', (e) => { e.stopPropagation(); selected = i; paint(); });
      ov.appendChild(ring); marks.push(ring);
      if (i === selected) {
        const [sx, sy] = ctx.stage.toScreen(sp.sx, sp.sy);
        const sr = h('div', { class: 'heal-ring src', style: { left: sx + 'px', top: sy + 'px', width: sp.r * 2 * k + 'px', height: sp.r * 2 * k + 'px', pointerEvents: 'auto', cursor: 'move' } });
        const link = h('div', { class: 'heal-link', style: { left: x + 'px', top: y + 'px', width: Math.hypot(sx - x, sy - y) + 'px', transform: `rotate(${Math.atan2(sy - y, sx - x)}rad)` } });
        sr.addEventListener('pointerdown', (e) => {
          e.stopPropagation(); sr.setPointerCapture(e.pointerId);
          const mv = (ev: PointerEvent) => {
            const q = ctx.stage.local(ev); const s = ctx.stage.toSource(q.x, q.y);
            if (s) { ctx.session.preview(withSpot(S(), i, { sx: s[0], sy: s[1] })); layout(); }
          };
          const upf = () => { sr.removeEventListener('pointermove', mv); sr.removeEventListener('pointerup', upf); ctx.session.commit(S(), 'Move source'); };
          sr.addEventListener('pointermove', mv); sr.addEventListener('pointerup', upf);
        });
        ov.append(link, sr); marks.push(link, sr);
      }
    });
  };

  let path: number[] | null = null;
  const tool: StageTool = {
    cursor: 'none',
    layout,
    down: (e, p) => {
      if (!ctx.session.source || (e.pointerType === 'touch' && !e.isPrimary)) return false;
      const s = ctx.stage.toSource(p.x, p.y);
      if (!s) return false;
      path = [s[0], s[1]];
      return true;
    },
    move: (_e, p) => {
      tool.hover!(p);
      if (!path) return;
      const s = ctx.stage.toSource(p.x, p.y);
      if (s) path.push(s[0], s[1]);
    },
    up: () => {
      if (!path || !ctx.session.source) return;
      const src = ctx.session.source;
      const r = prefs.size / 2;
      const L = Math.max(src.w, src.h);
      // spots along the stroke, spaced by the radius
      const pts: [number, number][] = [[path[0], path[1]]];
      for (let i = 2; i < path.length; i += 2) {
        const [lx, ly] = pts[pts.length - 1];
        if (Math.hypot((path[i] - lx) * src.w, (path[i + 1] - ly) * src.h) >= r * L * 0.9) pts.push([path[i], path[i + 1]]);
      }
      path = null;
      if (pts.length > 60) { toast('That stroke is long; try a few shorter ones.'); return; }
      const first = findSource(ctx, pts[0][0], pts[0][1], r);
      const dx = first[0] - pts[0][0], dy = first[1] - pts[0][1];
      const spots: HealSpot[] = pts.map(([x, y], i) => {
        const [sx, sy] = i === 0 || pts.length > 1 ? [x + dx, y + dy] : findSource(ctx, x, y, r);
        return { x, y, r, sx, sy, mode: prefs.mode, feather: prefs.feather };
      });
      const s = { ...S(), heal: [...S().heal, ...spots] };
      if (s.heal.length > 256) { toast('Up to 256 retouch spots per photo.'); return; }
      selected = s.heal.length - 1;
      ctx.session.commit(s, prefs.mode === 'heal' ? 'Heal' : 'Clone');
    },
    hover: (p) => {
      if (!p) { cursor.classList.add('hidden'); return; }
      cursor.classList.remove('hidden');
      cursorSize();
      cursor.style.left = p.x + 'px'; cursor.style.top = p.y + 'px';
    },
  };
  paint();
  return {
    el, tool, overlay: ov,
    key: (e: KeyboardEvent) => { if ((e.key === 'Backspace' || e.key === 'Delete') && selected >= 0) { ctx.session.edit((s) => { s.heal.splice(selected, 1); }, 'Remove spot'); selected = -1; return true; } return false; },
    cleanup: () => { cache = null; },
  };
}

function withSpot(s: Settings, i: number, patch: Partial<HealSpot>): Settings {
  return { ...s, heal: s.heal.map((h, j) => (j === i ? { ...h, ...patch } : h)) };
}
