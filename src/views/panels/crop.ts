// Crop & geometry: aspect presets, straighten (dial or draw the horizon),
// rotate/flip, perspective (incl. Auto) and the on-photo crop frame.
import { h, icon, clamp } from '../../ui/dom';
import { section, tip, toast } from '../../ui/controls';
import { ASPECTS, GEOMETRY_FIELDS, defaultSettings, type Settings } from '../../edit/settings';
import { aspectRatio, fitCrop, cropInside, frameSize, imageQuad } from '../../edit/math';
import { type Ctx, fieldSlider, withPath } from '../ctx';
import { dial } from '../widgets';
import { autoUpright } from '../../tools/auto';
import type { StageTool } from '../stage';

type Crop = Settings['geometry']['crop'];

/** Keep the crop inside the photo after a geometry change. */
export function constrain(ctx: Ctx, s: Settings): Settings {
  const src = ctx.session.source;
  if (!src) return s;
  const g = s.geometry;
  if (cropInside(src.w, src.h, g)) return s;
  const fs = frameSize(src.w, src.h, g.rot90);
  const ratio = aspectRatio(src.w, src.h, g) ?? (g.crop.w * fs.w) / (g.crop.h * fs.h);
  const c = fitCrop(src.w, src.h, g, ratio, g.crop.x + g.crop.w / 2, g.crop.y + g.crop.h / 2);
  const c2 = c.w * c.h < 0.05 ? fitCrop(src.w, src.h, g, ratio) : c;
  return { ...s, geometry: { ...g, crop: c2 } };
}

function geo(ctx: Ctx, f: (g: Settings['geometry']) => void, label: string, refit = false) {
  ctx.session.edit((s) => {
    f(s.geometry);
    const src = ctx.session.source!;
    if (refit) s.geometry.crop = fitCrop(src.w, src.h, s.geometry, aspectRatio(src.w, src.h, s.geometry));
    else Object.assign(s, constrain(ctx, s));
  }, label);
}

export function cropPanel(ctx: Ctx) {
  const S = () => ctx.session.s;
  const chips = h('div', { class: 'chips' });
  const paintChips = () => {
    chips.replaceChildren(...ASPECTS.filter((a) => a.id !== '2:3').map((a) => {
      const b = h('button', { class: 'chip' + (S().geometry.aspect === a.id ? ' on' : '') }, a.label);
      b.addEventListener('click', () => geo(ctx, (g) => { g.aspect = a.id; }, 'Aspect ' + a.label, true));
      return b;
    }));
  };
  ctx.binds.push(paintChips);
  const turn = tip(h('button', { class: 'icon-btn', onclick: () => geo(ctx, (g) => { g.portrait = !g.portrait; }, 'Turn crop', true) }, icon('rotR', 17)), 'Switch between landscape and portrait crop (3:2 ↔ 2:3)');
  const dl = dial({
    get: () => S().geometry.angle, min: -45, max: 45,
    onInput: (v) => ctx.session.preview(constrain(ctx, withPath(S(), 'geometry.angle', v))),
    onCommit: (v) => ctx.session.commit(constrain(ctx, withPath(S(), 'geometry.angle', v)), `Straighten ${v > 0 ? '+' : ''}${v.toFixed(1)}°`),
  });
  ctx.binds.push(() => dl.sync());
  const horizonBtn = tip(h('button', { class: 'btn sm' }, icon('ruler', 15), 'Draw horizon'), 'Draw along something that should be level (or upright)');
  let drawing = false;
  horizonBtn.addEventListener('click', () => { drawing = !drawing; horizonBtn.classList.toggle('primary', drawing); });

  const autoBtn = tip(h('button', { class: 'btn sm' }, icon('wand', 15), 'Auto'), 'Level the horizon and straighten converging verticals');
  autoBtn.addEventListener('click', () => {
    const src = ctx.session.source;
    if (!src) return;
    const r = autoUpright(src, ctx.renderer, { ...S().geometry, angle: 0, vertical: 0 }, ctx.session);
    if (!r) { toast('No clear lines found to straighten.'); return; }
    ctx.session.commit(constrain(ctx, { ...S(), geometry: { ...S().geometry, angle: r.angle, vertical: r.vertical } }), 'Auto upright');
    toast(`Straightened ${r.angle.toFixed(1)}°${r.vertical ? `, vertical ${r.vertical > 0 ? '+' : ''}${r.vertical}` : ''}`);
  });

  const persp = GEOMETRY_FIELDS.map((f) => fieldSlider(ctx, f, {
    onInput: (v) => ctx.session.preview(constrain(ctx, withPath(S(), f.path, v))),
    onCommit: (v) => ctx.session.commit(constrain(ctx, withPath(S(), f.path, v))),
  }).el);

  const tools = h('div', { class: 'row', style: { justifyContent: 'space-between' } },
    tip(h('button', { class: 'icon-btn', onclick: () => geo(ctx, (g) => { g.rot90 = (g.rot90 + 3) % 4; }, 'Rotate left', true) }, icon('rotL', 18)), 'Rotate left 90°'),
    tip(h('button', { class: 'icon-btn', onclick: () => geo(ctx, (g) => { g.rot90 = (g.rot90 + 1) % 4; }, 'Rotate right', true) }, icon('rotR', 18)), 'Rotate right 90°'),
    tip(h('button', { class: 'icon-btn', onclick: () => geo(ctx, (g) => { if (g.rot90 % 2) g.flipV = !g.flipV; else g.flipH = !g.flipH; }, 'Flip horizontal', true) }, icon('flipH', 18)), 'Flip horizontally'),
    tip(h('button', { class: 'icon-btn', onclick: () => geo(ctx, (g) => { if (g.rot90 % 2) g.flipH = !g.flipH; else g.flipV = !g.flipV; }, 'Flip vertical', true) }, icon('flipV', 18)), 'Flip vertically'),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn plain sm', onclick: () => ctx.session.edit((s) => { s.geometry = defaultSettings().geometry; }, 'Reset crop') }, 'Reset'));

  const body = h('div', null,
    section({ id: 'crop-aspect', title: 'Crop', body: [h('div', { class: 'row' }, chips, turn), tools] }).el,
    section({ id: 'crop-straighten', title: 'Straighten', body: [dl.el, h('div', { class: 'row', style: { marginTop: '8px' } }, horizonBtn, h('span', { class: 'grow' }))] }).el,
    section({ id: 'crop-persp', title: 'Perspective', body: [...persp, h('div', { class: 'row', style: { marginTop: '6px' } }, autoBtn)] }).el,
  );

  // ---------- overlay ----------
  const layer = h('div', { class: 'crop-layer' });
  const shades = [0, 1, 2, 3].map(() => h('div', { class: 'crop-shade' }));
  const thirds = [0, 1, 2, 3].map(() => h('div', { class: 'third' }));
  const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((d) => h('div', { class: 'handle h-' + d, 'data-h': d }));
  const rect = h('div', { class: 'crop-rect' }, ...thirds, ...handles);
  const horizon = h('div', { class: 'horizon-line hidden' });
  layer.append(...shades, rect, horizon);

  const layout = () => {
    const v = ctx.stage.view();
    const c = S().geometry.crop;
    const x = v.x + c.x * v.w, y = v.y + c.y * v.h, w = c.w * v.w, hh = c.h * v.h;
    Object.assign(rect.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: hh + 'px' });
    const W = ctx.stage.el.clientWidth, H = ctx.stage.el.clientHeight;
    const set = (el: HTMLElement, l: number, t: number, ww: number, hhh: number) => Object.assign(el.style, { left: l + 'px', top: t + 'px', width: Math.max(0, ww) + 'px', height: Math.max(0, hhh) + 'px' });
    set(shades[0], 0, 0, W, y); set(shades[1], 0, y + hh, W, H - y - hh); set(shades[2], 0, y, x, hh); set(shades[3], x + w, y, W - x - w, hh);
    const show = S().geometry.angle !== 0 || dragging ? 1 : 0.6;
    thirds.forEach((t, i) => {
      const vert = i < 2, k = (i % 2) + 1;
      Object.assign(t.style, vert ? { left: (w * k) / 3 + 'px', top: '0', width: '1px', height: '100%' } : { top: (hh * k) / 3 + 'px', left: '0', height: '1px', width: '100%' });
      t.style.opacity = String(show);
    });
  };

  let dragging = false;
  let start: { x: number; y: number; c: Crop; mode: string } | null = null;
  const onDown = (e: PointerEvent) => {
    const t = e.target as HTMLElement;
    if (!t.closest('.crop-rect')) return;
    e.stopPropagation();
    e.preventDefault();
    const p = ctx.stage.local(e);
    start = { x: p.x, y: p.y, c: { ...S().geometry.crop }, mode: t.dataset.h ?? 'move' };
    dragging = true;
    rect.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (!start) return;
    const p = ctx.stage.local(e);
    const v = ctx.stage.view();
    const dx = (p.x - start.x) / v.w, dy = (p.y - start.y) / v.h;
    const src = ctx.session.source!;
    const g = S().geometry;
    const fs = frameSize(src.w, src.h, g.rot90);
    const ratio = aspectRatio(src.w, src.h, g);
    const r0 = start.c;
    let c: Crop = { ...r0 };
    const m = start.mode;
    if (m === 'move') { c.x = r0.x + dx; c.y = r0.y + dy; }
    else {
      let x0 = r0.x, y0 = r0.y, x1 = r0.x + r0.w, y1 = r0.y + r0.h;
      if (m.includes('w')) x0 += dx; if (m.includes('e')) x1 += dx;
      if (m.includes('n')) y0 += dy; if (m.includes('s')) y1 += dy;
      const min = 0.04;
      if (x1 - x0 < min) { if (m.includes('w')) x0 = x1 - min; else x1 = x0 + min; }
      if (y1 - y0 < min) { if (m.includes('n')) y0 = y1 - min; else y1 = y0 + min; }
      if (ratio) {
        // keep the ratio: width drives height for side/corner handles (height for n/s)
        let wpx = (x1 - x0) * fs.w, hpx = (y1 - y0) * fs.h;
        if (m === 'n' || m === 's') wpx = hpx * ratio; else hpx = wpx / ratio;
        const nw = wpx / fs.w, nh = hpx / fs.h;
        if (m === 'n' || m === 's') { const cx = (x0 + x1) / 2; x0 = cx - nw / 2; x1 = cx + nw / 2; }
        else if (m === 'e' || m === 'w') { const cy = (y0 + y1) / 2; y0 = cy - nh / 2; y1 = cy + nh / 2; }
        else { if (m.includes('n')) y0 = y1 - nh; else y1 = y0 + nh; }
        if (m === 'n') y0 = y1 - nh; if (m === 's') y1 = y0 + nh;
      }
      c = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    // stay inside the photo: step back towards the last good crop
    const ok = (cc: Crop) => cropInside(src.w, src.h, g, cc);
    if (!ok(c)) {
      if (m === 'move') {
        const tryX = { ...c, y: r0.y }, tryY = { ...c, x: r0.x };
        c = ok(tryX) ? tryX : ok(tryY) ? tryY : S().geometry.crop;
        let lo = 0, hi = 1, best = S().geometry.crop;
        const target = { ...c };
        for (let i = 0; i < 14; i++) {
          const t = (lo + hi) / 2;
          const cand = { ...target, x: r0.x + (target.x - r0.x) * t, y: r0.y + (target.y - r0.y) * t };
          if (ok(cand)) { lo = t; best = cand; } else hi = t;
        }
        if (!ok(c)) c = best;
      } else {
        let lo = 0, hi = 1, best = r0;
        for (let i = 0; i < 14; i++) {
          const t = (lo + hi) / 2;
          const cand = { x: r0.x + (c.x - r0.x) * t, y: r0.y + (c.y - r0.y) * t, w: r0.w + (c.w - r0.w) * t, h: r0.h + (c.h - r0.h) * t };
          if (ok(cand)) { lo = t; best = cand; } else hi = t;
        }
        c = best;
      }
    }
    ctx.session.preview({ ...S(), geometry: { ...g, crop: c } });
    layout();
  };
  const onUp = () => {
    if (!start) return;
    start = null; dragging = false;
    ctx.session.commit(S(), 'Crop');
    layout();
  };
  rect.addEventListener('pointerdown', onDown);
  rect.addEventListener('pointermove', onMove);
  rect.addEventListener('pointerup', onUp);
  rect.addEventListener('pointercancel', onUp);

  // drawing the horizon
  let hz: { x: number; y: number } | null = null;
  const tool: StageTool = {
    fullFrame: true,
    layout,
    down: (_e, p) => { if (!drawing) return false; hz = p; horizon.classList.remove('hidden'); return true; },
    move: (_e, p) => {
      if (!hz) return;
      const dx = p.x - hz.x, dy = p.y - hz.y;
      Object.assign(horizon.style, { left: hz.x + 'px', top: hz.y + 'px', width: Math.hypot(dx, dy) + 'px', transform: `rotate(${Math.atan2(dy, dx)}rad)` });
    },
    up: (_e, p) => {
      if (!hz) return;
      const dx = p.x - hz.x, dy = p.y - hz.y;
      horizon.classList.add('hidden');
      const a0 = hz; hz = null;
      if (Math.hypot(dx, dy) < 20) return;
      let a = (Math.atan2(dy, dx) * 180) / Math.PI;
      // near vertical lines are made upright, others level
      if (a > 90) a -= 180; if (a < -90) a += 180;
      const corr = Math.abs(a) > 45 ? (a > 0 ? 90 - a : -90 - a) : -a;
      void a0;
      const angle = clamp(Math.round((S().geometry.angle + corr) * 10) / 10, -45, 45);
      ctx.session.commit(constrain(ctx, withPath(S(), 'geometry.angle', angle)), `Straighten ${angle.toFixed(1)}°`);
      drawing = false; horizonBtn.classList.remove('primary');
    },
  };
  // the image outline isn't needed on screen, but keep quad maths warm for constrain
  void imageQuad;

  return {
    el: body,
    tool,
    overlay: layer,
    cleanup: () => { drawing = false; },
  };
}
