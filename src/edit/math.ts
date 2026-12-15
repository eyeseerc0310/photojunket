// Colour, geometry and curve maths shared by the renderer and the tools.
import type { Pt, Settings } from './settings';

// ---------- Colour ----------

export const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
export const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(Math.max(c, 0), 1 / 2.4) - 0.055);

/** CIE xy chromaticity of a Planckian light at temperature K (Kim et al. 2002). */
export function kelvinToXy(K: number): [number, number] {
  const T = Math.min(25000, Math.max(1667, K));
  const t = 1e3 / T, t2 = t * t, t3 = t2 * t;
  const x = T <= 4000
    ? -0.2661239 * t3 - 0.2343589 * t2 + 0.8776956 * t + 0.17991
    : -3.0258469 * t3 + 2.1070379 * t2 + 0.2226347 * t + 0.24039;
  const x2 = x * x, x3 = x2 * x;
  const y = T <= 2222
    ? -1.1063814 * x3 - 1.3481102 * x2 + 2.18555832 * x - 0.20219683
    : T <= 4000
      ? -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867
      : 3.081758 * x3 - 5.8733867 * x2 + 3.75112997 * x - 0.37001483;
  return [x, y];
}

export function xyToLinearRgb(x: number, y: number): [number, number, number] {
  const X = x / y, Y = 1, Z = (1 - x - y) / y;
  return [
    3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z,
    -0.969266 * X + 1.8760108 * Y + 0.041556 * Z,
    0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z,
  ];
}

const whiteOf = (K: number) => { const [x, y] = kelvinToXy(K); return xyToLinearRgb(x, y); };

/** Base light temperature the "Warmth" scale is centred on. */
export const BASE_K = 5500;
export const warmthToK = (w: number, baseK = BASE_K) => baseK * Math.pow(2, w / 55);
export const kToWarmth = (K: number, baseK = BASE_K) => 55 * Math.log2(K / baseK);

/** Linear-RGB multipliers for a Warmth/Tint setting (as-shot = 0,0). */
export function wbGains(warmth: number, tint: number, baseK = BASE_K): [number, number, number] {
  const a = whiteOf(baseK), b = whiteOf(warmthToK(warmth, baseK));
  const g = [a[0] / b[0], a[1] / b[1], a[2] / b[2]];
  g[1] *= Math.pow(2, -tint / 160);
  // keep overall brightness steady
  const y = 0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2];
  return [g[0] / y, g[1] / y, g[2] / y];
}

/** Find the Warmth/Tint whose gains best turn `rgb` (linear) neutral. */
export function solveWb(rgb: [number, number, number], baseK = BASE_K): { warmth: number; tint: number } {
  const target = (w: number, t: number) => {
    const g = wbGains(w, t, baseK);
    const r = rgb[0] * g[0], gg = rgb[1] * g[1], b = rgb[2] * g[2];
    const m = (r + gg + b) / 3 || 1e-6;
    return Math.log(r / m + 1e-6) ** 2 + Math.log(gg / m + 1e-6) ** 2 + Math.log(b / m + 1e-6) ** 2;
  };
  let best = { warmth: 0, tint: 0 }, bestE = Infinity;
  for (let w = -100; w <= 100; w += 5) for (let t = -100; t <= 100; t += 5) {
    const e = target(w, t);
    if (e < bestE) { bestE = e; best = { warmth: w, tint: t }; }
  }
  let step = 2.5;
  while (step > 0.1) {
    let moved = false;
    for (const [dw, dt] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
      const w = Math.max(-100, Math.min(100, best.warmth + dw)), t = Math.max(-100, Math.min(100, best.tint + dt));
      const e = target(w, t);
      if (e < bestE) { bestE = e; best = { warmth: w, tint: t }; moved = true; }
    }
    if (!moved) step /= 2;
  }
  return { warmth: Math.round(best.warmth), tint: Math.round(best.tint) };
}

export const WB_PRESETS: { name: string; K?: number }[] = [
  { name: 'As shot' }, { name: 'Auto' },
  { name: 'Daylight', K: 5500 }, { name: 'Cloudy', K: 6500 }, { name: 'Shade', K: 7500 },
  { name: 'Tungsten', K: 2850 }, { name: 'Fluorescent', K: 3800 }, { name: 'Flash', K: 5500 },
];

export function linearToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Oklab hue angles (degrees) the eight colour-mixer bands are centred on. */
export const BAND_HUES = [25, 58, 105, 140, 195, 255, 295, 340];

export function bandWeights(hueDeg: number): number[] {
  const w = Array(8).fill(0);
  const h = ((hueDeg % 360) + 360) % 360;
  for (let i = 0; i < 8; i++) {
    const a = BAND_HUES[i], b = BAND_HUES[(i + 1) % 8] + (i === 7 ? 360 : 0);
    let hh = h; if (hh < a) hh += 360;
    if (hh >= a && hh < b) {
      const t = (hh - a) / (b - a);
      const s = t * t * (3 - 2 * t);
      w[i] = 1 - s; w[(i + 1) % 8] = s;
    }
  }
  return w;
}

// ---------- Curves ----------

/** Monotone cubic interpolation through the points, sampled n times over 0..1. */
export function sampleCurve(pts: Pt[], n = 256): Float32Array {
  const p = [...pts].sort((a, b) => a.x - b.x);
  const out = new Float32Array(n);
  if (p.length < 2) { for (let i = 0; i < n; i++) out[i] = i / (n - 1); return out; }
  const k = p.length;
  const d: number[] = [], m: number[] = [];
  for (let i = 0; i < k - 1; i++) d.push((p[i + 1].y - p[i].y) / Math.max(1e-6, p[i + 1].x - p[i].x));
  m.push(d[0]);
  for (let i = 1; i < k - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[k - 2]);
  for (let i = 0; i < k - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  let j = 0;
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    if (x <= p[0].x) { out[i] = p[0].y; continue; }
    if (x >= p[k - 1].x) { out[i] = p[k - 1].y; continue; }
    while (j < k - 2 && x > p[j + 1].x) j++;
    const h = p[j + 1].x - p[j].x, t = (x - p[j].x) / h;
    const t2 = t * t, t3 = t2 * t;
    out[i] = (2 * t3 - 3 * t2 + 1) * p[j].y + (t3 - 2 * t2 + t) * h * m[j] + (-2 * t3 + 3 * t2) * p[j + 1].y + (t3 - t2) * h * m[j + 1];
    out[i] = Math.min(1, Math.max(0, out[i]));
  }
  return out;
}

export const CURVE_PRESETS: { name: string; pts: Pt[] }[] = [
  { name: 'Linear', pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
  { name: 'Medium contrast', pts: [{ x: 0, y: 0 }, { x: 0.25, y: 0.21 }, { x: 0.5, y: 0.5 }, { x: 0.75, y: 0.8 }, { x: 1, y: 1 }] },
  { name: 'Strong contrast', pts: [{ x: 0, y: 0 }, { x: 0.25, y: 0.16 }, { x: 0.5, y: 0.5 }, { x: 0.75, y: 0.85 }, { x: 1, y: 1 }] },
  { name: 'Faded', pts: [{ x: 0, y: 0.1 }, { x: 0.3, y: 0.3 }, { x: 0.7, y: 0.72 }, { x: 1, y: 0.94 }] },
];

export const isLinearCurve = (pts: Pt[]) => pts.length === 2 && pts[0].x === 0 && pts[0].y === 0 && pts[1].x === 1 && pts[1].y === 1;

// ---------- Geometry ----------

export type M3 = number[]; // row-major 3x3

export const mul = (a: M3, b: M3): M3 => {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) o[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return o;
};
export function inv(m: M3): M3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C || 1e-12;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}
export function apply(m: M3, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

export type Geo = Settings['geometry'];

/** Size of the photo after 90° turns. */
export function frameSize(W: number, H: number, rot90: number) {
  return rot90 % 2 ? { w: H, h: W } : { w: W, h: H };
}

/** Source uv (0..1 of the original) → frame uv (0..1 of the turned, straightened, corrected photo before crop). */
export function forwardMatrix(W: number, H: number, g: Geo): M3 {
  const { w: Wf, h: Hf } = frameSize(W, H, g.rot90);
  const S2C: M3 = [W, 0, -W / 2, 0, H, -H / 2, 0, 0, 1];
  const F: M3 = [g.flipH ? -1 : 1, 0, 0, 0, g.flipV ? -1 : 1, 0, 0, 0, 1];
  let O: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let i = 0; i < ((g.rot90 % 4) + 4) % 4; i++) O = mul([0, -1, 0, 1, 0, 0, 0, 0, 1], O);
  const N: M3 = [2 / Wf, 0, 0, 0, 2 / Hf, 0, 0, 0, 1];
  const Ni = inv(N);
  const vc = -g.vertical / 100 * 0.45, hc = -g.horizontal / 100 * 0.45;
  const P: M3 = [1, 0, 0, 0, 1, 0, hc, vc, 1];
  // a perspective about the centre: shift so the centre stays put and the scale is kept
  const th = (g.angle * Math.PI) / 180;
  const R: M3 = [Math.cos(th), -Math.sin(th), 0, Math.sin(th), Math.cos(th), 0, 0, 0, 1];
  const C2Q: M3 = [1 / Wf, 0, 0.5, 0, 1 / Hf, 0.5, 0, 0, 1];
  return mul(C2Q, mul(R, mul(Ni, mul(P, mul(N, mul(O, mul(F, S2C)))))));
}

/** Output uv (0..1 of the cropped result) → source uv. */
export function outputToSource(W: number, H: number, g: Geo, crop = g.crop): M3 {
  const Fm = forwardMatrix(W, H, g);
  const Cm: M3 = [crop.w, 0, crop.x, 0, crop.h, crop.y, 0, 0, 1];
  return mul(inv(Fm), Cm);
}

/** The photo's outline in frame uv. */
export function imageQuad(W: number, H: number, g: Geo): [number, number][] {
  const F = forwardMatrix(W, H, g);
  return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => apply(F, x, y));
}

function inside(quad: [number, number][], x: number, y: number) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = quad[i], [bx, by] = quad[(i + 1) % 4];
    const c = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (Math.abs(c) < 1e-9) continue;
    const s = Math.sign(c);
    if (sign === 0) sign = s; else if (s !== sign) return false;
  }
  return true;
}

export function cropInside(W: number, H: number, g: Geo, c = g.crop) {
  const q = imageQuad(W, H, g);
  const e = 1e-5;
  return [[c.x + e, c.y + e], [c.x + c.w - e, c.y + e], [c.x + c.w - e, c.y + c.h - e], [c.x + e, c.y + c.h - e]].every(([x, y]) => inside(q, x, y));
}

/** Aspect ratio (width/height in pixels) the crop should keep, or null for free.
 *  `portrait` holds the "turn the ratio" switch (3:2 ↔ 2:3). */
export function aspectRatio(W: number, H: number, g: Geo): number | null {
  if (g.aspect === 'free') return null;
  const { w, h } = frameSize(W, H, g.rot90);
  let r = w / h;
  if (g.aspect !== 'original') { const [a, b] = g.aspect.split(':').map(Number); r = a / b; }
  return g.portrait ? 1 / r : r;
}

/** Largest crop of the given pixel aspect that fits inside the photo, centred on (cx, cy). */
export function fitCrop(W: number, H: number, g: Geo, ratio: number | null, cx = 0.5, cy = 0.5) {
  const { w: Wf, h: Hf } = frameSize(W, H, g.rot90);
  // start from the full frame in the right aspect, shrink until it fits
  let w = 1, h = 1;
  if (ratio) { const fr = Wf / Hf; if (ratio > fr) h = fr / ratio; else w = ratio / fr; }
  let lo = 0, hi = 1;
  const at = (s: number) => ({ x: cx - (w * s) / 2, y: cy - (h * s) / 2, w: w * s, h: h * s });
  if (cropInside(W, H, g, at(1))) return at(1);
  for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (cropInside(W, H, g, at(m))) lo = m; else hi = m; }
  return at(lo);
}

/** Pixel size of the edited result. */
export function outputSize(W: number, H: number, g: Geo) {
  const { w, h } = frameSize(W, H, g.rot90);
  return { w: Math.max(1, Math.round(g.crop.w * w)), h: Math.max(1, Math.round(g.crop.h * h)) };
}
