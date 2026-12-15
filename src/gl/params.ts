// Turns an edit (Settings) into the numbers the shaders need.
import { type Settings, type Wheel, isEdited } from '../edit/settings';
import { sampleCurve, wbGains, isLinearCurve, linearToOklab, toLinear, BASE_K } from '../edit/math';

export interface Lut { size: number; data: Float32Array; id: string }

export interface SourceInfo { w: number; h: number; raw: boolean; baseK: number }

export interface LookInput { settings: Partial<Settings>; amount: number; lut?: Lut | null }

export interface Params {
  key: string;
  gain: [number, number, number];
  tone: [number, number, number, number];
  tone2: [number, number, number, number];
  maskCount: number;
  mTone: Float32Array; mTone2: Float32Array; mWb: Float32Array; mDetail: Float32Array;
  curves: Float32Array; curveRows: number; curveKey: string;
  curveOn: [number, number, number, number];
  hsl: Float32Array; hslOn: number;
  sat: [number, number];
  grade: Float32Array; gradeBlend: [number, number];
  detail: [number, number, number, number]; // clarity, texture, sharpen, radius (px at full size)
  detail2: [number, number, number, number];
  fx: [number, number, number, number];
  spots: Float32Array; spotCount: number; spotsKey: string;
  lut: Lut | null; lutAmount: number;
  needsMid: boolean; needsLow: boolean; needsLocal: boolean;
  edited: boolean;
}

function wheelVec(w: Wheel): [number, number, number] {
  if (!w.sat && !w.lum) return [0, 0, 0];
  // colour of the wheel's hue at full saturation, in Oklab
  const h = ((w.hue % 360) + 360) % 360 / 60;
  const x = 1 - Math.abs((h % 2) - 1);
  const [r, g, b] = h < 1 ? [1, x, 0] : h < 2 ? [x, 1, 0] : h < 3 ? [0, 1, x] : h < 4 ? [0, x, 1] : h < 5 ? [x, 0, 1] : [1, 0, x];
  const [, A, B] = linearToOklab(toLinear(r), toLinear(g), toLinear(b));
  const n = Math.hypot(A, B) || 1;
  const s = (w.sat / 100) * 0.07;
  return [(A / n) * s, (B / n) * s, (w.lum / 100) * 0.12];
}

const add = (a: number, b: number | undefined, k: number) => a + (b ?? 0) * k;

/** Blend a look's own adjustments into the edit, scaled by its amount (0..1). */
export function mergeLook(s: Settings, look: Partial<Settings> | undefined, k: number): { s: Settings; curve: Settings['curves'] | null } {
  if (!look || k <= 0) return { s, curve: null };
  const o: Settings = JSON.parse(JSON.stringify(s));
  if (look.light) for (const key of Object.keys(o.light) as (keyof Settings['light'])[]) o.light[key] = add(o.light[key], (look.light as any)[key], k);
  if (look.colour) {
    o.colour.warmth = add(o.colour.warmth, look.colour.warmth, k);
    o.colour.tint = add(o.colour.tint, look.colour.tint, k);
    o.colour.vibrance = add(o.colour.vibrance, look.colour.vibrance, k);
    o.colour.saturation = add(o.colour.saturation, look.colour.saturation, k);
  }
  if (look.hsl) for (const ch of ['h', 's', 'l'] as const) for (let i = 0; i < 8; i++) o.hsl[ch][i] = add(o.hsl[ch][i], look.hsl[ch]?.[i], k);
  if (look.detail) for (const key of ['clarity', 'texture', 'grain', 'vignette'] as const) o.detail[key] = add(o.detail[key], (look.detail as any)[key], k);
  const curve = look.curves ?? null;
  return { s: o, curve };
}

export function prepare(s0: Settings, src: SourceInfo, lookIn?: LookInput | null): Params {
  const k = lookIn ? Math.max(0, Math.min(1, lookIn.amount)) : 0;
  const { s, curve: lookCurve } = mergeLook(s0, lookIn?.settings, k);
  const L = s.light, C = s.colour, D = s.detail;
  const baseK = src.baseK || BASE_K;
  const g = wbGains(C.warmth, C.tint, baseK);
  const rawEv = src.raw ? 0.35 : 0;
  const e = Math.pow(2, L.exposure + rawEv);
  const shoulder = src.raw ? 1 : Math.min(1, Math.max(0, L.exposure / 1.5));

  const masks = s.masks.filter((m) => !m.hidden).slice(0, 8);
  const mTone = new Float32Array(32), mTone2 = new Float32Array(32), mWb = new Float32Array(24), mDetail = new Float32Array(32);
  masks.forEach((m, i) => {
    const a = m.adjust;
    mTone.set([a.exposure, a.contrast / 100, a.highlights / 100, a.shadows / 100], i * 4);
    mTone2.set([a.whites / 100, a.blacks / 100, a.saturation / 100, isLinearCurve(a.curve) ? 0 : 1], i * 4);
    const wg = wbGains(a.warmth, a.tint, BASE_K);
    mWb.set([Math.log2(wg[0]), Math.log2(wg[1]), Math.log2(wg[2])], i * 3);
    mDetail.set([a.clarity / 100, a.texture / 100, a.sharpness / 100, a.noise / 100], i * 4);
  });

  // curve rows: 0 global, 1 look, 2..9 masks ; rgba = master, r, g, b
  const rows = 10;
  const curves = new Float32Array(256 * 4 * rows);
  const putRow = (row: number, c: Settings['curves']) => {
    const m = sampleCurve(c.rgb), r = sampleCurve(c.r), gg = sampleCurve(c.g), b = sampleCurve(c.b);
    for (let i = 0; i < 256; i++) curves.set([m[i], r[i], gg[i], b[i]], (row * 256 + i) * 4);
  };
  const lin = { rgb: [{ x: 0, y: 0 }, { x: 1, y: 1 }], r: [{ x: 0, y: 0 }, { x: 1, y: 1 }], g: [{ x: 0, y: 0 }, { x: 1, y: 1 }], b: [{ x: 0, y: 0 }, { x: 1, y: 1 }] };
  putRow(0, s.curves);
  putRow(1, lookCurve ?? lin);
  masks.forEach((m, i) => putRow(2 + i, { ...lin, rgb: m.adjust.curve }));
  const curveOn = (c: Settings['curves']) => !(isLinearCurve(c.rgb) && isLinearCurve(c.r) && isLinearCurve(c.g) && isLinearCurve(c.b));
  const curveKey = JSON.stringify([s.curves, lookCurve, masks.map((m) => m.adjust.curve)]);

  const hsl = new Float32Array(32);
  let hslOn = 0;
  for (let i = 0; i < 8; i++) {
    hsl.set([(s.hsl.h[i] / 100) * 30, s.hsl.s[i] / 100, s.hsl.l[i] / 100, 0], i * 4);
    if (s.hsl.h[i] || s.hsl.s[i] || s.hsl.l[i]) hslOn = 1;
  }

  const grade = new Float32Array(16);
  const G = s.grading;
  [G.shadows, G.midtones, G.highlights, G.global].forEach((w, i) => grade.set([...wheelVec(w), 0], i * 4));
  if (lookIn?.settings.grading) {
    const lg = lookIn.settings.grading;
    [lg.shadows, lg.midtones, lg.highlights, lg.global].forEach((w, i) => {
      if (!w) return;
      const v = wheelVec(w);
      for (let j = 0; j < 3; j++) grade[i * 4 + j] += v[j] * k;
    });
  }

  // heal spots: x, y, radius(px), feather | sx, sy, mode, ring lod
  const spots = new Float32Array(Math.max(2, s.heal.length * 2) * 4);
  const long = Math.max(src.w, src.h);
  s.heal.slice(0, 256).forEach((h, i) => {
    const r = h.r * long;
    spots.set([h.x, h.y, r, h.feather], i * 8);
    spots.set([h.sx, h.sy, h.mode === 'heal' ? 1 : 0, Math.max(0, Math.log2(r / 6))], i * 8 + 4);
  });

  const maskDetail = masks.some((m) => m.adjust.clarity || m.adjust.texture || m.adjust.sharpness || m.adjust.noise);
  const needsLow = D.clarity !== 0 || masks.some((m) => m.adjust.clarity);
  const needsMid = D.texture !== 0 || D.nrLuma > 0 || D.nrColor > 0 || D.sharpenMasking > 0 || maskDetail;
  const needsLocal = needsLow || needsMid || D.sharpen > 0;

  const lut = lookIn?.lut ?? null;
  const p: Params = {
    key: '',
    gain: [g[0] * e, g[1] * e, g[2] * e],
    tone: [L.contrast / 100, L.highlights / 100, L.shadows / 100, L.whites / 100],
    tone2: [L.blacks / 100, shoulder, src.raw ? 0.22 : 0, 0],
    maskCount: masks.length,
    mTone, mTone2, mWb, mDetail,
    curves, curveRows: rows, curveKey,
    curveOn: [curveOn(s.curves) ? 1 : 0, lookCurve && curveOn(lookCurve) ? 1 : 0, k, 0],
    hsl, hslOn,
    sat: [C.vibrance / 100, C.saturation / 100],
    grade, gradeBlend: [G.blending / 100, G.balance / 100],
    detail: [D.clarity / 100, D.texture / 100, D.sharpen / 100, D.sharpenRadius],
    detail2: [D.sharpenDetail / 100, D.sharpenMasking / 100, D.nrLuma / 100, D.nrColor / 100],
    fx: [D.vignette / 100, D.grain / 100, 0, 1.5],
    spots, spotCount: Math.min(256, s.heal.length), spotsKey: JSON.stringify(s.heal),
    lut, lutAmount: k,
    needsMid, needsLow, needsLocal,
    edited: isEdited(s0),
  };
  p.key = JSON.stringify([p.gain, p.tone, p.tone2, Array.from(mTone), Array.from(mTone2), Array.from(mWb), curveKey, p.curveOn, Array.from(hsl), p.sat, Array.from(grade), p.gradeBlend, p.spotsKey, lut?.id, p.lutAmount]);
  return p;
}
