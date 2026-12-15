// Masks: brush, linear and radial gradients, AI masks (subject, sky, people),
// combined with add / subtract / intersect, each mask with its own adjustments.
import { h, icon, clamp } from '../../ui/dom';
import { section, slider, segmented, tip, menu, toast, promptDialog, toggle } from '../../ui/controls';
import { type Mask, type MaskComponent, type MaskOp, type Stroke, MASK_FIELDS, defaultMaskAdjust, clone, type Settings } from '../../edit/settings';
import { type Ctx } from '../ctx';
import type { StageTool } from '../stage';
import { curveEditor } from '../widgets';
import { segment } from '../../ai/ai';
import { findSky } from '../../tools/auto';
import { prepare } from '../../gl/params';
import { db, uid } from '../../db/db';
import { isLinearCurve } from '../../edit/math';

type CompType = 'brush' | 'linear' | 'radial' | 'subject' | 'sky' | 'people';
const TYPES: { id: CompType; label: string; icon: string; ai?: boolean }[] = [
  { id: 'subject', label: 'Select subject', icon: 'subject', ai: true },
  { id: 'sky', label: 'Select sky', icon: 'sky', ai: true },
  { id: 'people', label: 'Select people', icon: 'person', ai: true },
  { id: 'brush', label: 'Brush', icon: 'brush' },
  { id: 'linear', label: 'Linear gradient', icon: 'linear' },
  { id: 'radial', label: 'Radial gradient', icon: 'radial' },
];

const brushPrefs = { size: 0.06, feather: 0.6, flow: 0.8, erase: false };

export function masksPanel(ctx: Ctx) {
  const S = () => ctx.session.s;
  let activeMask = S().masks[0]?.id ?? null;
  let activeComp = 0;
  let overlayOn = true;
  const am = () => S().masks.find((m) => m.id === activeMask) ?? null;
  const ac = () => am()?.components[activeComp] ?? null;

  const list = h('div', { class: 'col', style: { gap: '2px' } });
  const detail = h('div');
  const root = h('div');

  // ---------- creating masks / components ----------
  const makeComp = async (t: CompType, op: MaskOp): Promise<MaskComponent | null> => {
    const src = ctx.session.source;
    if (!src) return null;
    if (t === 'brush') return { type: 'brush', op, strokes: [] };
    if (t === 'linear') return { type: 'linear', op, x0: 0.5, y0: 0.15, x1: 0.5, y1: 0.55, invert: false };
    if (t === 'radial') return { type: 'radial', op, cx: 0.5, cy: 0.5, rx: 0.22, ry: 0.22, angle: 0, feather: 0.5, invert: false };
    const t0 = toast(t === 'sky' ? 'Finding the sky…' : 'Finding ' + (t === 'people' ? 'people' : 'the subject') + '… (first time downloads a small model)', { progress: true });
    try {
      let blob: Blob;
      if (t === 'sky') {
        const c = findSky(src, ctx.renderer, ctx.session);
        blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'));
      } else {
        const p = prepare({ ...S(), masks: [], look: null }, ctx.session.info(), null);
        blob = await segment(t, ctx.renderer, src, p);
      }
      const id = 'ai:' + uid();
      await db.put('blobs', blob, id);
      ctx.session.masks.putAi(id, await createImageBitmap(blob));
      t0.done(t === 'sky' ? 'Sky selected' : 'Selected');
      return { type: 'ai', op, kind: t, blob: id, invert: false };
    } catch (e: any) {
      console.error(e);
      t0.done('Could not run the smart selection on this device: ' + (e?.message ?? e), 5000);
      return null;
    }
  };

  const newMask = async (t: CompType) => {
    if (S().masks.length >= 8) { toast('Up to 8 masks per photo.'); return; }
    const comp = await makeComp(t, 'add');
    if (!comp) return;
    const m: Mask = { id: uid(), name: TYPES.find((x) => x.id === t)!.label.replace('Select ', '').replace(/^./, (c) => c.toUpperCase()), components: [comp], adjust: defaultMaskAdjust() };
    activeMask = m.id; activeComp = 0;
    ctx.session.edit((s) => { s.masks.push(m); }, 'New mask: ' + m.name);
  };
  const addComp = async (t: CompType, op: MaskOp) => {
    const comp = await makeComp(t, op);
    if (!comp || !am()) return;
    ctx.session.edit((s) => { const m = s.masks.find((x) => x.id === activeMask)!; m.components.push(comp); activeComp = m.components.length - 1; }, (op === 'add' ? 'Add ' : op === 'subtract' ? 'Subtract ' : 'Intersect ') + t);
  };
  const typeMenu = (anchor: Element, pick: (t: CompType) => void) => menu(anchor, [
    { heading: 'Smart' }, ...TYPES.filter((t) => t.ai).map((t) => ({ label: t.label, icon: t.icon, onClick: () => pick(t.id) })),
    { sep: true }, ...TYPES.filter((t) => !t.ai).map((t) => ({ label: t.label, icon: t.icon, onClick: () => pick(t.id) })),
  ]);

  const editMask = (f: (m: Mask, s: Settings) => void, label: string) => ctx.session.edit((s) => { const m = s.masks.find((x) => x.id === activeMask); if (m) f(m, s); }, label);

  // ---------- panel ----------
  const paint = () => {
    if (activeMask && !am()) { activeMask = S().masks[0]?.id ?? null; activeComp = 0; }
    if (am() && activeComp >= am()!.components.length) activeComp = Math.max(0, am()!.components.length - 1);
    list.replaceChildren(...S().masks.map((m, i) => {
      const b = h('button', { class: 'mask-item' + (m.id === activeMask ? ' on' : '') },
        h('div', { class: 'mthumb' }, icon(compIcon(m.components[0]), 18)),
        h('div', { class: 'grow' }, h('div', { style: { fontWeight: '600' } }, m.name), h('div', { class: 'caption' }, m.components.length + ' part' + (m.components.length > 1 ? 's' : '') + (m.hidden ? ' · hidden' : ''))),
        tip(h('span', { class: 'icon-btn sm', role: 'button', onclick: (e: Event) => { e.stopPropagation(); ctx.session.edit((s) => { s.masks[i].hidden = !s.masks[i].hidden; }, m.hidden ? 'Show mask' : 'Hide mask'); } }, icon(m.hidden ? 'eyeOff' : 'eye', 16)), m.hidden ? 'Show' : 'Hide'),
        h('span', { class: 'icon-btn sm', role: 'button', onclick: (e: Event) => { e.stopPropagation(); maskMenu(e.currentTarget as Element, m); } }, icon('more', 16)));
      b.addEventListener('click', () => { activeMask = m.id; activeComp = 0; paint(); applyTool(); ctx.stage.draw(); });
      return b;
    }));
    const addBtn = h('button', { class: 'btn sm' }, icon('plus', 15), 'New mask');
    addBtn.addEventListener('click', () => typeMenu(addBtn, newMask));
    list.appendChild(h('div', { class: 'row', style: { marginTop: '8px' } }, addBtn, h('span', { class: 'grow' }),
      h('span', { class: 'caption' }, 'Overlay'), toggle(overlayOn, (v) => { overlayOn = v; ctx.stage.draw(); }, 'Show mask overlay').el));
    paintDetail();
  };

  const maskMenu = (anchor: Element, m: Mask) => menu(anchor, [
    { label: 'Rename…', icon: 'ruler', onClick: async () => { const n = await promptDialog('Rename mask', m.name); if (n) ctx.session.edit((s) => { s.masks.find((x) => x.id === m.id)!.name = n; }, 'Rename mask'); } },
    { label: 'Duplicate', icon: 'copy', onClick: () => ctx.session.edit((s) => { if (s.masks.length < 8) { const c = clone(m); c.id = uid(); c.name += ' copy'; s.masks.push(c); activeMask = c.id; } }, 'Duplicate mask') },
    { label: m.invert ? 'Un-invert mask' : 'Invert mask', icon: 'contrast', onClick: () => ctx.session.edit((s) => { const mm = s.masks.find((x) => x.id === m.id)!; mm.invert = !mm.invert; }, 'Invert mask') },
    { sep: true },
    { label: 'Delete mask', icon: 'trash', danger: true, onClick: () => ctx.session.edit((s) => { s.masks = s.masks.filter((x) => x.id !== m.id); }, 'Delete mask') },
  ]);

  const adjBinds: (() => void)[] = [];
  const paintDetail = () => {
    adjBinds.length = 0;
    const m = am();
    if (!m) {
      detail.replaceChildren(h('div', { style: { padding: '8px 16px 16px' } }, h('p', { class: 'tool-hint' }, 'Masks let you adjust just part of the photo. Start with a smart selection (subject, sky, people), a brush, or a gradient.'),
        h('div', { class: 'chips' }, ...TYPES.map((t) => h('button', { class: 'chip', onclick: () => newMask(t.id) }, icon(t.icon, 15), t.label)))));
      return;
    }
    // components
    const comps = h('div', { class: 'col', style: { gap: '4px' } }, ...m.components.map((c, i) => {
      const opSeg = i === 0 ? null : segmented([{ id: 'add', label: 'Add' }, { id: 'subtract', label: 'Subtract' }, { id: 'intersect', label: 'Intersect' }], c.op, (v) => editMask((mm) => { mm.components[i].op = v as MaskOp; }, 'Mask: ' + v));
      const row = h('div', { class: 'mask-item' + (i === activeComp ? ' on' : ''), role: 'button' },
        h('div', { class: 'mthumb' }, icon(compIcon(c), 17)),
        h('div', { class: 'grow' }, h('div', { style: { fontWeight: '500' } }, compName(c)), opSeg ? h('div', { style: { marginTop: '4px' } }, opSeg.el) : null),
        m.components.length > 1 ? h('span', { class: 'icon-btn sm', role: 'button', onclick: (e: Event) => { e.stopPropagation(); editMask((mm) => { mm.components.splice(i, 1); }, 'Remove part'); } }, icon('x', 15)) : null);
      row.addEventListener('click', () => { activeComp = i; paintDetail(); applyTool(); layout(); });
      return row;
    }));
    const addPart = (op: MaskOp, label: string) => { const b = h('button', { class: 'btn sm' }, icon(op === 'add' ? 'plus' : 'minus', 14), label); b.addEventListener('click', () => typeMenu(b, (t) => addComp(t, op))); return b; };
    const c = ac();
    const toolOpts: HTMLElement[] = [];
    if (c?.type === 'brush') {
      const mode = segmented([{ id: 'paint', label: 'Paint', icon: 'brush' }, { id: 'erase', label: 'Erase', icon: 'eraser' }], brushPrefs.erase ? 'erase' : 'paint', (v) => { brushPrefs.erase = v === 'erase'; }, 'block');
      toolOpts.push(mode.el,
        slider({ label: 'Size', min: 0.005, max: 0.4, step: 0.001, value: brushPrefs.size, fmt: (v) => Math.round(v * 1000) / 10 + '%', onInput: (v) => { brushPrefs.size = v; }, onCommit: () => {} }).el,
        slider({ label: 'Feather', min: 0, max: 1, step: 0.01, value: brushPrefs.feather, fmt: (v) => Math.round(v * 100) + '', onInput: (v) => { brushPrefs.feather = v; }, onCommit: () => {} }).el,
        slider({ label: 'Flow', min: 0.05, max: 1, step: 0.01, value: brushPrefs.flow, fmt: (v) => Math.round(v * 100) + '', help: 'How much each pass adds. Lower builds up gently.', onInput: (v) => { brushPrefs.flow = v; }, onCommit: () => {} }).el,
        h('p', { class: 'tool-hint', style: { margin: '4px 0 0' } }, 'Paint on the photo. Apple Pencil pressure is used. Two fingers zoom and pan.'));
    } else if (c?.type === 'radial') {
      toolOpts.push(slider({ label: 'Feather', min: 0, max: 1, step: 0.01, value: c.feather, fmt: (v) => Math.round(v * 100) + '',
        onInput: (v) => { ctx.session.preview(withComp(S(), activeMask!, activeComp, { feather: v })); },
        onCommit: (v) => ctx.session.commit(withComp(S(), activeMask!, activeComp, { feather: v }), 'Feather') }).el);
    }
    if (c && c.type !== 'brush') {
      toolOpts.push(h('label', { class: 'row', style: { justifyContent: 'space-between', minHeight: '36px' } }, h('span', null, 'Invert'),
        toggle((c as any).invert, (v) => editMask((mm) => { (mm.components[activeComp] as any).invert = v; }, v ? 'Invert' : 'Un-invert')).el));
      if (c.type !== 'ai') toolOpts.push(h('p', { class: 'tool-hint', style: { margin: '0' } }, c.type === 'linear' ? 'Drag the dots to place the gradient. Full effect starts at the first dot and fades out by the second.' : 'Drag the centre to move, and the dots on the edge to resize.'));
    }
    // adjustments
    const sliders = MASK_FIELDS.map((f) => {
      const sl = slider({
        label: f.label, min: f.min, max: f.max, step: f.step, centre: f.centre, fmt: f.fmt, value: (m.adjust as any)[f.path],
        onInput: (v) => ctx.session.preview(withAdjust(S(), activeMask!, f.path, v)),
        onCommit: (v) => ctx.session.commit(withAdjust(S(), activeMask!, f.path, v), `${m.name}: ${f.label} ${f.fmt ? f.fmt(v) : v}`),
      });
      adjBinds.push(() => { const mm = am(); if (mm) sl.set((mm.adjust as any)[f.path]); });
      return sl.el;
    });
    const ce = curveEditor({
      get: () => am()?.adjust.curve ?? [{ x: 0, y: 0 }, { x: 1, y: 1 }], colour: getComputedStyle(document.documentElement).getPropertyValue('--text').trim(),
      onInput: (p) => ctx.session.preview(withAdjust(S(), activeMask!, 'curve', p)),
      onCommit: (p) => ctx.session.commit(withAdjust(S(), activeMask!, 'curve', p), m.name + ': curve'),
    });
    adjBinds.push(() => ce.sync());
    const curveOpen = !isLinearCurve(m.adjust.curve);
    detail.replaceChildren(
      section({ id: 'mask-parts', title: 'Selection', body: [comps, h('div', { class: 'row', style: { marginTop: '6px' } }, addPart('add', 'Add'), addPart('subtract', 'Subtract')), ...toolOpts] }).el,
      section({ id: 'mask-adjust', title: m.name + ' adjustments', onReset: () => editMask((mm) => { mm.adjust = defaultMaskAdjust(); }, 'Reset mask adjustments'), edited: () => JSON.stringify(m.adjust) !== JSON.stringify(defaultMaskAdjust()), body: sliders }).el,
      section({ id: 'mask-curve', title: 'Curve', open: curveOpen, body: [ce.el] }).el,
    );
  };

  // ---------- on-photo tools ----------
  const ov = h('div', { class: 'crop-layer' });
  const cursor = h('div', { class: 'brush-cursor hidden' }, h('div', { class: 'inner' }));
  ov.appendChild(cursor);
  let gizmo: HTMLElement[] = [];

  const layout = () => {
    gizmo.forEach((g) => g.remove()); gizmo = [];
    const c = ac();
    if (!c || !ctx.session.source) return;
    const st = ctx.stage;
    const W = ctx.session.source.w, H = ctx.session.source.h, L = Math.max(W, H);
    const pin = (u: number, v: number, onMove: (u: number, v: number) => void, cls = '') => {
      const [x, y] = st.toScreen(u, v);
      const p = h('div', { class: 'pin ' + cls, style: { left: x + 'px', top: y + 'px', pointerEvents: 'auto' } });
      p.addEventListener('pointerdown', (e) => {
        e.stopPropagation(); p.setPointerCapture(e.pointerId);
        const mv = (ev: PointerEvent) => { const q = st.local(ev); const s = st.toSource(q.x, q.y); if (s) onMove(s[0], s[1]); };
        const upf = () => { p.removeEventListener('pointermove', mv); p.removeEventListener('pointerup', upf); ctx.session.commit(S(), 'Move mask'); };
        p.addEventListener('pointermove', mv); p.addEventListener('pointerup', upf);
      });
      ov.appendChild(p); gizmo.push(p);
    };
    const line = (x0: number, y0: number, x1: number, y1: number, dashed = false) => {
      const l = h('div', { class: 'gizmo-line' + (dashed ? ' dashed' : ''), style: { left: x0 + 'px', top: y0 + 'px', width: Math.hypot(x1 - x0, y1 - y0) + 'px', transform: `rotate(${Math.atan2(y1 - y0, x1 - x0)}rad)` } });
      ov.appendChild(l); gizmo.push(l);
    };
    const live = (patch: any) => ctx.session.preview(withComp(S(), activeMask!, activeComp, patch));
    if (c.type === 'linear') {
      const [ax, ay] = st.toScreen(c.x0, c.y0), [bx, by] = st.toScreen(c.x1, c.y1);
      const dx = bx - ax, dy = by - ay, n = Math.hypot(dx, dy) || 1, px = (-dy / n) * 2000, py = (dx / n) * 2000;
      line(ax - px, ay - py, ax + px, ay + py); line(bx - px, by - py, bx + px, by + py, true);
      pin(c.x0, c.y0, (u, v) => { live({ x0: u, y0: v }); layout(); });
      pin(c.x1, c.y1, (u, v) => { live({ x1: u, y1: v }); layout(); });
    } else if (c.type === 'radial') {
      const [cx, cy] = st.toScreen(c.cx, c.cy);
      const k = st.pxPerSource() * L;
      const e = h('div', { class: 'gizmo-ellipse', style: { left: cx - c.rx * k + 'px', top: cy - c.ry * k + 'px', width: 2 * c.rx * k + 'px', height: 2 * c.ry * k + 'px', transform: `rotate(${c.angle}rad)` } });
      const fi = 1 - c.feather;
      const e2 = h('div', { class: 'gizmo-ellipse dashed', style: { left: cx - c.rx * k * fi + 'px', top: cy - c.ry * k * fi + 'px', width: 2 * c.rx * k * fi + 'px', height: 2 * c.ry * k * fi + 'px', transform: `rotate(${c.angle}rad)` } });
      ov.append(e, e2); gizmo.push(e, e2);
      pin(c.cx, c.cy, (u, v) => { live({ cx: u, cy: v }); layout(); });
      const ca = Math.cos(c.angle), sa = Math.sin(c.angle);
      pin(c.cx + (c.rx * L * ca) / W, c.cy + (c.rx * L * sa) / H, (u, v) => {
        const dx = (u - c.cx) * W, dy = (v - c.cy) * H;
        live({ rx: Math.max(0.01, Math.hypot(dx, dy) / L), angle: Math.atan2(dy, dx) }); layout();
      }, 'src');
      pin(c.cx - (c.ry * L * sa) / W, c.cy + (c.ry * L * ca) / H, (u, v) => {
        const dx = (u - c.cx) * W, dy = (v - c.cy) * H;
        live({ ry: Math.max(0.01, Math.hypot(dx, dy) / L) }); layout();
      }, 'src');
    }
  };

  let stroke: Stroke | null = null;
  const brushTool: StageTool = {
    cursor: 'none',
    layout,
    maskShow: () => overlayOn ? S().masks.filter((m) => !m.hidden).findIndex((m) => m.id === activeMask) : -1,
    down: (e, p) => {
      const c = ac();
      if (!c || c.type !== 'brush' || !ctx.session.source) return false;
      if (e.pointerType === 'touch' && !e.isPrimary) return false;
      const s = ctx.stage.toSource(p.x, p.y);
      if (!s) return false;
      stroke = { size: brushPrefs.size, feather: brushPrefs.feather, flow: brushPrefs.flow, erase: brushPrefs.erase, pts: [s[0], s[1], pressure(e)] };
      // edit the live settings in place while painting; committed as one step when done
      const n = withComp(S(), activeMask!, activeComp, {});
      const comp = n.masks.find((m) => m.id === activeMask)!.components[activeComp] as Extract<MaskComponent, { type: 'brush' }>;
      comp.strokes = [...comp.strokes, stroke];
      ctx.session.s = n;
      liveMask();
      return true;
    },
    move: (e, p) => {
      brushTool.hover!(p);
      if (!stroke) return;
      const evs = (e as any).getCoalescedEvents?.() ?? [e];
      for (const ev of evs) {
        const q = ctx.stage.local(ev);
        const s = ctx.stage.toSource(q.x, q.y);
        if (s) stroke.pts.push(s[0], s[1], pressure(ev));
      }
      liveMask();
    },
    up: () => {
      if (!stroke) return;
      stroke = null;
      ctx.session.commit(ctx.session.s, brushPrefs.erase ? 'Erase mask' : 'Brush mask');
    },
    hover: (p) => {
      const c = ac();
      if (!p || !c || c.type !== 'brush' || !ctx.session.source) { cursor.classList.add('hidden'); return; }
      const d = brushPrefs.size * Math.max(ctx.session.source.w, ctx.session.source.h) * ctx.stage.pxPerSource();
      cursor.classList.remove('hidden');
      Object.assign(cursor.style, { left: p.x + 'px', top: p.y + 'px', width: d + 'px', height: d + 'px' });
      (cursor.firstChild as HTMLElement).style.width = (cursor.firstChild as HTMLElement).style.height = d * (1 - brushPrefs.feather) + 'px';
    },
  };
  const liveMask = () => {
    const src = ctx.session.source;
    if (!src) return;
    const { layers, keys } = ctx.session.masks.layersFor(S().masks);
    ctx.renderer.setMasks(src, layers as any, keys);
    ctx.session.emit('change', { live: true });
  };

  const applyTool = () => { ctx.setTool(brushTool); };

  root.append(h('div', { style: { padding: '10px 10px 6px' } }, list), detail);
  ctx.binds.push(() => { paint(); layout(); });
  paint();
  applyTool();
  return { el: root, tool: brushTool, overlay: ov, cleanup: () => {} };
}

function pressure(e: PointerEvent) {
  if (e.pointerType === 'pen') return clamp(e.pressure || 0.5, 0.05, 1);
  return 1;
}

function compIcon(c?: MaskComponent) {
  if (!c) return 'layers';
  if (c.type === 'ai') return c.kind === 'sky' ? 'sky' : c.kind === 'people' ? 'person' : 'subject';
  return c.type === 'brush' ? 'brush' : c.type === 'linear' ? 'linear' : 'radial';
}
function compName(c: MaskComponent) {
  if (c.type === 'ai') return { subject: 'Subject', sky: 'Sky', people: 'People', background: 'Background' }[c.kind] + (c.invert ? ' (inverted)' : '');
  if (c.type === 'brush') return 'Brush · ' + c.strokes.length + ' stroke' + (c.strokes.length === 1 ? '' : 's');
  return (c.type === 'linear' ? 'Linear gradient' : 'Radial gradient') + (c.invert ? ' (inverted)' : '');
}

function withComp(s: Settings, maskId: string, i: number, patch: any): Settings {
  return { ...s, masks: s.masks.map((m) => m.id !== maskId ? m : { ...m, components: m.components.map((c, j) => (j === i ? { ...c, ...patch } : c)) }) };
}
function withAdjust(s: Settings, maskId: string, key: string, v: any): Settings {
  return { ...s, masks: s.masks.map((m) => m.id !== maskId ? m : { ...m, adjust: { ...m.adjust, [key]: v } }) };
}
