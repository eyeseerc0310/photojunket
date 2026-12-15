// Adjust: histogram, Auto, Light, Colour (+ colour mixer), Curve, Grading, Detail.
import { h, icon } from '../../ui/dom';
import { section, segmented, slider, more, tip, menu, toast } from '../../ui/controls';
import { LIGHT_FIELDS, WB_FIELDS, SAT_FIELDS, DETAIL_FIELDS, DETAIL_MORE, BANDS, BAND_COLOURS, groupEdited, defaultSettings, type Settings, type Wheel, type Pt } from '../../edit/settings';
import { WB_PRESETS, kToWarmth, warmthToK, solveWb, toLinear, linearToOklab, bandWeights, CURVE_PRESETS } from '../../edit/math';
import { type Ctx, fieldSlider, withPath, cloneS } from '../ctx';
import { curveEditor, colourWheel, histogram } from '../widgets';
import { autoEnhance, autoWhiteBalance } from '../../tools/auto';
import { store } from '../../state';

export function adjustPanel(ctx: Ctx) {
  const S = () => ctx.session.s;
  const sections: { refresh(): void }[] = [];
  const reg = <T extends { refresh(): void }>(x: T) => { sections.push(x); return x; };
  const resetGroup = (f: (d: Settings, s: Settings) => void, label: string) => ctx.session.edit((s) => f(defaultSettings(), s), label);

  // ---------- top: histogram + auto ----------
  const histo = histogram();
  const clipBtn = (side: 'l' | 'r') => {
    const b = h('button', { class: 'clip-btn ' + side + (store.prefs.clip ? ' on' : ''), title: 'Show clipped highlights and shadows on the photo' });
    b.addEventListener('click', () => { store.setPrefs({ clip: !store.prefs.clip }); ctx.stage.draw(); document.querySelectorAll('.clip-btn').forEach((x) => x.classList.toggle('on', store.prefs.clip)); });
    return b;
  };
  const autoBtn = tip(h('button', { class: 'btn', onclick: async () => { await autoEnhance(ctx.session, ctx.renderer); toast('Auto adjusted. Every slider is still yours to change.'); } }, icon('wand', 16), 'Auto'), 'One tap for balanced light, white balance and colour');
  const top = h('div', { class: 'insp-top' },
    h('div', { class: 'histo-wrap' }, histo.el, clipBtn('l'), clipBtn('r')),
    h('div', { class: 'row' }, autoBtn, h('span', { class: 'grow' }),
      tip(h('button', { class: 'btn plain sm', onclick: () => ctx.session.commit(withLook(defaultSettings(), S()), 'Reset adjustments') }, 'Reset all'), 'Reset light, colour and detail (keeps crop, masks and retouching)')));

  // ---------- Light ----------
  const light = reg(section({
    id: 'light', title: 'Light', edited: () => groupEdited(S(), 'light'),
    onReset: () => resetGroup((d, s) => { s.light = d.light; }, 'Reset Light'),
    body: LIGHT_FIELDS.map((f) => fieldSlider(ctx, f).el),
  }));

  // ---------- Colour ----------
  const isRaw = ctx.session.photo.kind === 'raw';
  const baseK = ctx.session.info().baseK;
  const wbLabel = h('button', { class: 'btn sm', style: { justifySelf: 'start' } });
  const paintWb = () => {
    const c = S().colour;
    wbLabel.replaceChildren(h('span', null, c.wbPreset || 'Custom'), icon('down', 14));
    wbLabel.title = isRaw ? `≈ ${Math.round(warmthToK(c.warmth, baseK) / 50) * 50} K` : '';
  };
  ctx.binds.push(paintWb);
  wbLabel.addEventListener('click', () => menu(wbLabel, WB_PRESETS.map((p) => ({
    label: p.name, checked: S().colour.wbPreset === p.name,
    onClick: async () => {
      if (p.name === 'As shot') ctx.session.edit((s) => { s.colour.warmth = 0; s.colour.tint = 0; s.colour.wbPreset = 'As shot'; }, 'White balance: As shot');
      else if (p.name === 'Auto') { const r = await autoWhiteBalance(ctx.session, ctx.renderer); ctx.session.edit((s) => { s.colour.warmth = r.warmth; s.colour.tint = r.tint; s.colour.wbPreset = 'Auto'; }, 'White balance: Auto'); }
      else ctx.session.edit((s) => { s.colour.warmth = Math.round(Math.max(-100, Math.min(100, kToWarmth(p.K!, baseK)))); s.colour.tint = 0; s.colour.wbPreset = p.name; }, 'White balance: ' + p.name);
    },
  }))));
  const dropper = tip(h('button', { class: 'icon-btn' }, icon('pipette', 18)), 'Pick something that should be neutral grey or white');
  let dropOn = false;
  const setDrop = (on: boolean) => {
    dropOn = on; dropper.classList.toggle('on', on);
    ctx.setTool(on ? {
      cursor: 'crosshair',
      down: (_e, p) => {
        const suv = ctx.stage.toSource(p.x, p.y);
        if (!suv || !ctx.session.source) return true;
        const rgb = ctx.renderer.probe(ctx.session.source, ctx.session.params(), suv, 3, true).map(toLinear) as [number, number, number];
        const r = solveWb(rgb, baseK);
        ctx.session.edit((s) => { s.colour.warmth = r.warmth; s.colour.tint = r.tint; s.colour.wbPreset = 'Custom'; }, 'White balance: picked');
        setDrop(false);
        return true;
      },
    } : null);
  };
  dropper.addEventListener('click', () => setDrop(!dropOn));
  const wbSliders = WB_FIELDS.map((f) => fieldSlider(ctx, f, {
    gradient: f.path.endsWith('warmth') ? 'linear-gradient(90deg,#4a8cff,#d9d9d9 50%,#ffc23d)' : 'linear-gradient(90deg,#3fbf5a,#d9d9d9 50%,#d65ad1)',
    onCommit: (v) => ctx.session.commit({ ...withPath(S(), f.path, v), colour: { ...withPath(S(), f.path, v).colour, wbPreset: 'Custom' } }),
  }).el);

  // colour mixer (HSL)
  let band = 0;
  let prop: 'h' | 's' | 'l' = 's';
  const swatches = h('div', { class: 'swatches' });
  const swBtns = BAND_COLOURS.map((c, i) => {
    const b = tip(h('button', { class: 'swatch', style: { background: c } }), BANDS[i]);
    b.addEventListener('click', () => { band = i; paintHsl(); });
    swatches.appendChild(b);
    return b;
  });
  const hslSl = (['h', 's', 'l'] as const).map((k) => {
    const sl = slider({
      label: { h: 'Hue', s: 'Saturation', l: 'Luminance' }[k], min: -100, max: 100, step: 1, centre: true, value: 0,
      fmt: (v) => (v > 0 ? '+' : '') + Math.round(v),
      help: { h: 'Shifts this colour towards its neighbours.', s: 'How intense this colour is.', l: 'How bright this colour is.' }[k],
      onInput: (v) => ctx.session.preview(withHsl(S(), k, band, v)),
      onCommit: (v) => ctx.session.commit(withHsl(S(), k, band, v), `${BANDS[band]} ${{ h: 'hue', s: 'saturation', l: 'luminance' }[k]} ${v > 0 ? '+' : ''}${Math.round(v)}`),
    });
    return { k, sl };
  });
  const paintHsl = () => {
    swBtns.forEach((b, i) => { b.classList.toggle('on', i === band); b.classList.toggle('edited', !!(S().hsl.h[i] || S().hsl.s[i] || S().hsl.l[i])); });
    hslSl.forEach(({ k, sl }) => sl.set(S().hsl[k][band]));
    const c = BAND_COLOURS[band];
    hslSl[0].sl.el.querySelector('.rail')!.setAttribute('style', `background: linear-gradient(90deg, ${BAND_COLOURS[(band + 7) % 8]}, ${c}, ${BAND_COLOURS[(band + 1) % 8]})`);
    hslSl[0].sl.el.classList.add('grad');
    hslSl[1].sl.el.querySelector('.rail')!.setAttribute('style', `background: linear-gradient(90deg, #888, ${c})`);
    hslSl[1].sl.el.classList.add('grad');
  };
  ctx.binds.push(paintHsl);
  const propSeg = segmented([{ id: 's', label: 'Saturation' }, { id: 'l', label: 'Luminance' }, { id: 'h', label: 'Hue' }], prop, (v) => { prop = v as any; }, 'block');
  const target = tip(h('button', { class: 'btn sm' }, icon('hand', 15), 'Adjust on photo'), 'Drag up or down on the photo to change the colour under your finger');
  let targetOn = false;
  const setTarget = (on: boolean) => {
    targetOn = on; target.classList.toggle('primary', on);
    if (!on) { ctx.setTool(null); return; }
    let start: { y: number; w: number[]; base: Settings } | null = null;
    ctx.setTool({
      cursor: 'ns-resize',
      down: (_e, p) => {
        const suv = ctx.stage.toSource(p.x, p.y);
        if (!suv || !ctx.session.source) return true;
        const rgb = ctx.renderer.probe(ctx.session.source, ctx.session.params(), suv, 2, false).map(toLinear);
        const [, a, b] = linearToOklab(rgb[0], rgb[1], rgb[2]);
        const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
        const w = bandWeights(hue);
        band = w.indexOf(Math.max(...w)); paintHsl();
        start = { y: p.y, w, base: cloneS(S()) };
        return true;
      },
      move: (_e, p) => {
        if (!start) return;
        const d = (start.y - p.y) * 0.5;
        const n = cloneS(start.base);
        start.w.forEach((wt, i) => { if (wt > 0.01) n.hsl[prop][i] = Math.max(-100, Math.min(100, Math.round(start!.base.hsl[prop][i] + d * wt))); });
        ctx.session.preview(n); paintHsl();
      },
      up: () => { if (start) { ctx.session.commit(S(), 'Colour mixer: on photo'); start = null; } },
    });
  };
  target.addEventListener('click', () => setTarget(!targetOn));

  const colour = reg(section({
    id: 'colour', title: 'Colour', edited: () => groupEdited(S(), 'wb') || groupEdited(S(), 'colour') || groupEdited(S(), 'hsl'),
    onReset: () => resetGroup((d, s) => { s.colour = d.colour; s.hsl = d.hsl; }, 'Reset Colour'),
    body: [
      h('div', { class: 'row', style: { justifyContent: 'space-between', margin: '2px 0 2px' } }, h('span', { class: 'caption' }, 'White balance'), h('div', { class: 'row', style: { gap: '2px' } }, wbLabel, dropper)),
      ...wbSliders,
      ...SAT_FIELDS.map((f) => fieldSlider(ctx, f).el),
      ...more('More colour', [
        h('div', { class: 'label-sm sub-head' }, 'Colour mixer'),
        swatches,
        ...hslSl.map((x) => x.sl.el),
        h('div', { class: 'row', style: { marginTop: '6px' } }, target, h('span', { class: 'grow' })),
        h('div', { style: { marginTop: '6px' } }, propSeg.el),
      ], 'hsl'),
    ],
  }));

  // ---------- Curve ----------
  let ch: 'rgb' | 'r' | 'g' | 'b' = 'rgb';
  const chColour = { rgb: 'var(--text)', r: '#ff453a', g: '#30d158', b: '#0a84ff' };
  const resolveColour = (c: string) => c.startsWith('var(') ? getComputedStyle(document.documentElement).getPropertyValue(c.slice(4, -1)).trim() : c;
  let ce = makeCurve();
  function makeCurve() {
    return curveEditor({
      get: () => S().curves[ch], colour: resolveColour(chColour[ch]),
      onInput: (p: Pt[]) => ctx.session.preview(withPath(S(), 'curves.' + ch, p)),
      onCommit: (p: Pt[]) => ctx.session.commit(withPath(S(), 'curves.' + ch, p), 'Tone curve' + (ch === 'rgb' ? '' : ' (' + ch.toUpperCase() + ')')),
      under: () => (ch === 'rgb' ? [] : [S().curves.rgb]),
    });
  }
  const curveHolder = h('div', null, ce.el);
  const chSeg = segmented([{ id: 'rgb', label: 'RGB' }, { id: 'r', label: 'Red' }, { id: 'g', label: 'Green' }, { id: 'b', label: 'Blue' }], ch, (v) => {
    ch = v as any; ce = makeCurve(); curveHolder.replaceChildren(ce.el); requestAnimationFrame(() => ce.sync());
  }, 'block');
  const presetBtn = h('button', { class: 'btn sm' }, 'Presets', icon('down', 14));
  presetBtn.addEventListener('click', () => menu(presetBtn, CURVE_PRESETS.map((p) => ({ label: p.name, onClick: () => ctx.session.commit(withPath(S(), 'curves.' + ch, p.pts.map((q) => ({ ...q }))), 'Curve: ' + p.name) }))));
  ctx.binds.push(() => ce.sync());
  const curve = reg(section({
    id: 'curve', title: 'Curve', open: false, edited: () => groupEdited(S(), 'curves'),
    onReset: () => resetGroup((d, s) => { s.curves = d.curves; }, 'Reset Curve'),
    body: [chSeg.el, h('div', { style: { height: '8px' } }), curveHolder,
      h('div', { class: 'row', style: { marginTop: '8px' } }, presetBtn, h('span', { class: 'grow' }), h('span', { class: 'caption' }, 'Tap to add · double-tap to remove'))],
  }));

  // ---------- Grading ----------
  const wheelCell = (key: 'shadows' | 'midtones' | 'highlights' | 'global', label: string) => {
    const path = 'grading.' + key;
    const wh = colourWheel({
      get: () => S().grading[key],
      onInput: (w: Wheel) => ctx.session.preview(withPath(S(), path, w)),
      onCommit: (w: Wheel) => ctx.session.commit(withPath(S(), path, w), label + ' colour'),
    });
    const lum = slider({
      label: 'Brightness', min: -100, max: 100, step: 1, centre: true, value: S().grading[key].lum, fmt: (v) => (v > 0 ? '+' : '') + Math.round(v),
      onInput: (v) => ctx.session.preview(withPath(S(), path + '.lum', v)),
      onCommit: (v) => ctx.session.commit(withPath(S(), path + '.lum', v), label + ' brightness'),
    });
    ctx.binds.push(() => { wh.sync(); lum.set(S().grading[key].lum); });
    return h('div', { class: 'wheel-cell' }, h('span', { class: 'caption' }, label), wh.el, lum.el);
  };
  const gradeSl = (k: 'blending' | 'balance', label: string, help: string) => {
    const sl = slider({
      label, min: k === 'blending' ? 0 : -100, max: 100, step: 1, centre: k === 'balance', def: k === 'blending' ? 50 : 0, value: S().grading[k], help,
      onInput: (v) => ctx.session.preview(withPath(S(), 'grading.' + k, v)),
      onCommit: (v) => ctx.session.commit(withPath(S(), 'grading.' + k, v), label + ' ' + Math.round(v)),
    });
    ctx.binds.push(() => sl.set(S().grading[k]));
    return sl.el;
  };
  const grading = reg(section({
    id: 'grading', title: 'Colour grading', open: false, edited: () => groupEdited(S(), 'grading'),
    onReset: () => resetGroup((d, s) => { s.grading = d.grading; }, 'Reset Colour grading'),
    body: [
      h('div', { class: 'wheels' }, wheelCell('shadows', 'Shadows'), wheelCell('midtones', 'Midtones'), wheelCell('highlights', 'Highlights'), wheelCell('global', 'Global')),
      gradeSl('blending', 'Blending', 'How much the shadow, midtone and highlight ranges overlap.'),
      gradeSl('balance', 'Balance', 'Moves the split between shadows and highlights.'),
    ],
  }));

  // ---------- Detail ----------
  const detail = reg(section({
    id: 'detail', title: 'Detail & effects', open: false, edited: () => groupEdited(S(), 'detail'),
    onReset: () => resetGroup((d, s) => { s.detail = d.detail; }, 'Reset Detail'),
    body: [...DETAIL_FIELDS.map((f) => fieldSlider(ctx, f).el), ...more('More', DETAIL_MORE.map((f) => fieldSlider(ctx, f).el), 'detail')],
  }));

  const refresh = () => sections.forEach((s) => s.refresh());
  ctx.binds.push(refresh);
  const el = h('div', null, top, light.el, colour.el, curve.el, grading.el, detail.el);
  return { el, histo, cleanup: () => { setDrop(false); setTarget(false); } };
}

function withHsl(s: Settings, k: 'h' | 's' | 'l', i: number, v: number): Settings {
  const arr = [...s.hsl[k]];
  arr[i] = v;
  return { ...s, hsl: { ...s.hsl, [k]: arr } };
}

/** Defaults for the adjustment groups, keeping geometry, masks, healing and the look. */
function withLook(d: Settings, s: Settings): Settings {
  return { ...d, geometry: s.geometry, masks: s.masks, heal: s.heal, look: s.look };
}
