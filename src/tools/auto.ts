// Smart tools that read the photo: Auto (light, white balance, colour),
// auto white balance, match look, auto upright and the sky finder.
import type { Session } from '../edit/session';
import type { Renderer, Source } from '../gl/renderer';
import { prepare } from '../gl/params';
import { defaultSettings, clone, type Settings } from '../edit/settings';
import { solveWb, toLinear, linearToOklab, forwardMatrix, apply, type Geo } from '../edit/math';

const lum8 = (d: Uint8Array, i: number) => 0.2126 * toLinear(d[i] / 255) + 0.7152 * toLinear(d[i + 1] / 255) + 0.0722 * toLinear(d[i + 2] / 255);

function basePixels(session: Session, r: Renderer, long = 256) {
  const p = prepare(defaultSettings(), session.info(), null);
  return r.analysisPixels(session.source!, p, long, false);
}

export function estimateWb(data: Uint8Array, baseK: number) {
  // grey-world over well-exposed, not-too-colourful pixels
  let R = 0, G = 0, B = 0, n = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = toLinear(data[i] / 255), g = toLinear(data[i + 1] / 255), b = toLinear(data[i + 2] / 255);
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (y < 0.03 || Math.max(r, g, b) > 0.97) continue;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const sat = (mx - mn) / (mx + 1e-4);
    const w = 1 - Math.min(1, sat / 0.6);
    if (w <= 0) continue;
    R += r * w; G += g * w; B += b * w; n += w;
  }
  if (n < 10) return { warmth: 0, tint: 0 };
  return solveWb([R / n, G / n, B / n], baseK);
}

export async function autoWhiteBalance(session: Session, r: Renderer) {
  if (!session.source) return { warmth: 0, tint: 0 };
  const px = basePixels(session, r);
  return estimateWb(px.data, session.info().baseK);
}

function percentile(sorted: Float32Array, q: number) { return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]; }

export async function autoEnhance(session: Session, r: Renderer) {
  if (!session.source) return;
  const px = basePixels(session, r, 256);
  const wb = estimateWb(px.data, session.info().baseK);
  const n = px.data.length / 4;
  const Y = new Float32Array(n);
  for (let i = 0; i < n; i++) Y[i] = lum8(px.data, i * 4);
  const sorted = Y.slice().sort();
  const med = Math.max(1e-4, percentile(sorted, 0.5));
  const target = 0.16;
  let ev = Math.log2(target / med) * 0.75;
  ev = Math.max(-1.5, Math.min(2, ev));
  const k = Math.pow(2, ev);
  const enc = (y: number) => Math.pow(Math.min(1.5, y * k), 1 / 2.2);
  const hi = enc(percentile(sorted, 0.995)), lo = enc(percentile(sorted, 0.005));
  const clipped = sorted.filter((v) => v * k >= 0.98).length / n;
  let mean = 0, m2 = 0;
  for (let i = 0; i < n; i += 3) { const e = enc(Y[i]); mean += e; m2 += e * e; }
  const cnt = Math.ceil(n / 3); mean /= cnt;
  const std = Math.sqrt(Math.max(0, m2 / cnt - mean * mean));
  const dark = sorted.filter((v) => enc(v / k * k) < 0.18).length / n;
  const s = clone(session.s);
  s.light.exposure = +ev.toFixed(2);
  s.light.highlights = Math.round(Math.max(-70, Math.min(0, -(clipped * 900) - (hi > 1 ? (hi - 1) * 120 : 0))));
  s.light.shadows = Math.round(Math.max(0, Math.min(45, dark * 90)));
  s.light.whites = Math.round(Math.max(-30, Math.min(40, (0.96 - Math.min(hi, 1.1)) * 160)));
  s.light.blacks = Math.round(Math.max(-35, Math.min(20, (0.02 - lo) * 250)));
  s.light.contrast = Math.round(Math.max(-15, Math.min(25, (0.24 - std) * 140)));
  s.colour.warmth = Math.round(wb.warmth * 0.75);
  s.colour.tint = Math.round(wb.tint * 0.75);
  s.colour.wbPreset = 'Auto';
  s.colour.vibrance = Math.max(s.colour.vibrance, 15);
  session.commit(s, 'Auto');
}

// ---------- Match look ----------

export interface Stats { L: number[]; a: number; b: number; C: number }

export function statsOf(data: Uint8Array): Stats {
  const n = data.length / 4;
  const Ls = new Float32Array(n);
  let A = 0, B = 0, C = 0;
  for (let i = 0; i < n; i++) {
    const [l, a, b] = linearToOklab(toLinear(data[i * 4] / 255), toLinear(data[i * 4 + 1] / 255), toLinear(data[i * 4 + 2] / 255));
    Ls[i] = l; A += a; B += b; C += Math.hypot(a, b);
  }
  Ls.sort();
  return { L: [0.02, 0.15, 0.35, 0.5, 0.65, 0.85, 0.98].map((q) => percentile(Ls, q)), a: A / n, b: B / n, C: C / n };
}

export async function pixelsOfBlob(blob: Blob, long = 192): Promise<Uint8Array> {
  const bmp = await createImageBitmap(blob);
  const s = long / Math.max(bmp.width, bmp.height);
  const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d')!;
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return new Uint8Array(g.getImageData(0, 0, w, h).data.buffer);
}

function wheelFromOffset(a: number, b: number): { hue: number; sat: number } {
  const mag = Math.hypot(a, b);
  if (mag < 1e-4) return { hue: 0, sat: 0 };
  let best = 0, bestD = -Infinity;
  for (let hue = 0; hue < 360; hue += 2) {
    const hh = hue / 60, x = 1 - Math.abs((hh % 2) - 1);
    const [r, g, bb] = hh < 1 ? [1, x, 0] : hh < 2 ? [x, 1, 0] : hh < 3 ? [0, 1, x] : hh < 4 ? [0, x, 1] : hh < 5 ? [x, 0, 1] : [1, 0, x];
    const [, A, B] = linearToOklab(toLinear(r), toLinear(g), toLinear(bb));
    const d = (A * a + B * b) / (Math.hypot(A, B) || 1);
    if (d > bestD) { bestD = d; best = hue; }
  }
  return { hue: best, sat: Math.min(100, Math.round((mag / 0.07) * 100)) };
}

/** Settings that move the current photo's tones and colours towards the reference's. */
export function matchSettings(cur: Stats, ref: Stats): Partial<Settings> {
  const enc = (L: number) => Math.max(0, Math.min(1, L));
  const pts = cur.L.map((l, i) => ({ x: enc(l), y: enc(ref.L[i]) }));
  const curve = [{ x: 0, y: Math.max(0, Math.min(0.25, ref.L[0] - cur.L[0])) }];
  for (const p of pts) if (p.x > curve[curve.length - 1].x + 0.04 && p.x < 0.97) curve.push(p);
  curve.push({ x: 1, y: Math.max(0.75, Math.min(1, 1 + (ref.L[6] - cur.L[6]))) });
  for (let i = 1; i < curve.length; i++) curve[i].y = Math.max(curve[i].y, curve[i - 1].y);
  const sat = Math.max(-60, Math.min(60, Math.round((ref.C / Math.max(0.005, cur.C) - 1) * 70)));
  const wh = wheelFromOffset(ref.a - cur.a, ref.b - cur.b);
  const d = defaultSettings();
  return {
    colour: { ...d.colour, saturation: sat },
    curves: { rgb: curve, r: d.curves.r, g: d.curves.g, b: d.curves.b },
    grading: { ...d.grading, global: { hue: wh.hue, sat: wh.sat, lum: 0 } },
  };
}

export function currentStats(session: Session, r: Renderer): Stats {
  const p = session.params();
  const px = r.analysisPixels(session.source!, p, 192, false);
  return statsOf(px.data);
}

// ---------- Auto upright ----------

interface Line { x0: number; y0: number; x1: number; y1: number; vertical: boolean; w: number }

function detectLines(px: { w: number; h: number; data: Uint8Array }): Line[] {
  const { w, h, data } = px;
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  const mag = new Float32Array(w * h), ori = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
    const gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
    mag[i] = Math.hypot(gx, gy); ori[i] = Math.atan2(gy, gx);
  }
  const sorted = Array.from(mag).sort((a, b) => b - a);
  const thr = Math.max(40, sorted[Math.floor(sorted.length * 0.08)]);
  const lines: Line[] = [];
  const diag = Math.hypot(w, h);
  for (const vertical of [true, false]) {
    const angs: number[] = [];
    for (let a = -30; a <= 30; a += 0.5) angs.push(a);
    const nr = Math.ceil(diag * 2);
    const acc = new Float32Array(angs.length * nr);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (mag[i] < thr) continue;
      // edge direction is perpendicular to the gradient
      let dir = (ori[i] * 180) / Math.PI + 90;
      dir = ((dir % 180) + 180) % 180;
      const dev = vertical ? dir - 90 : dir > 90 ? dir - 180 : dir;
      if (Math.abs(dev) > 32) continue;
      for (let k = 0; k < angs.length; k++) {
        if (Math.abs(angs[k] - dev) > 3) continue;
        const t = ((vertical ? 90 + angs[k] : angs[k]) * Math.PI) / 180;
        // normal form: rho = x*sin(t) - y*cos(t)
        const rho = x * Math.sin(t) - y * Math.cos(t);
        acc[k * nr + Math.round(rho + diag)] += 1;
      }
    }
    const minVotes = (vertical ? h : w) * 0.18;
    for (let pass = 0; pass < 10; pass++) {
      let best = -1, bv = minVotes;
      for (let i = 0; i < acc.length; i++) if (acc[i] > bv) { bv = acc[i]; best = i; }
      if (best < 0) break;
      const k = Math.floor(best / nr), ri = best % nr;
      for (let dk = -6; dk <= 6; dk++) for (let dr = -8; dr <= 8; dr++) { const kk = k + dk, rr = ri + dr; if (kk >= 0 && kk < angs.length && rr >= 0 && rr < nr) acc[kk * nr + rr] = 0; }
      const t = ((vertical ? 90 + angs[k] : angs[k]) * Math.PI) / 180;
      const rho = ri - diag;
      const dx = Math.cos(t), dy = Math.sin(t), cx = rho * Math.sin(t), cy = -rho * Math.cos(t);
      lines.push({ x0: (cx - dx * diag) / w, y0: (cy - dy * diag) / h, x1: (cx + dx * diag) / w, y1: (cy + dy * diag) / h, vertical, w: bv });
    }
  }
  return lines;
}

export function autoUpright(src: Source, r: Renderer, geo: Geo, session: Session): { angle: number; vertical: number } | null {
  const px = r.analysisPixels(src, session.params(defaultSettings()), 480, false);
  const lines = detectLines(px);
  const vs = lines.filter((l) => l.vertical), hs = lines.filter((l) => !l.vertical);
  if (!vs.length && !hs.length) return null;
  const cost = (angle: number, vertical: number) => {
    const F = forwardMatrix(src.w, src.h, { ...geo, angle, vertical });
    let c = 0;
    for (const l of lines) {
      const [ax, ay] = apply(F, l.x0, l.y0), [bx, by] = apply(F, l.x1, l.y1);
      const dx = (bx - ax) * src.w, dy = (by - ay) * src.h;
      const s = l.vertical ? dx / Math.hypot(dx, dy) : dy / Math.hypot(dx, dy);
      c += s * s * l.w;
    }
    return c;
  };
  let best = { angle: 0, vertical: 0 }, bc = Infinity;
  const vRange = vs.length >= 2 ? 60 : 0;
  for (let a = -12; a <= 12; a += 0.5) for (let v = -vRange; v <= vRange; v += 4) {
    const c = cost(a, v);
    if (c < bc) { bc = c; best = { angle: a, vertical: v }; }
  }
  for (let a = best.angle - 0.5; a <= best.angle + 0.5; a += 0.1) for (let v = best.vertical - 4; v <= best.vertical + 4; v += 1) {
    if (Math.abs(v) > vRange) continue;
    const c = cost(a, v);
    if (c < bc) { bc = c; best = { angle: a, vertical: v }; }
  }
  return { angle: Math.round(best.angle * 10) / 10, vertical: Math.round(best.vertical) };
}

// ---------- Sky (colour, brightness, smoothness and position) ----------

export function findSky(src: Source, r: Renderer, session: Session): HTMLCanvasElement {
  const px = r.analysisPixels(src, session.params(defaultSettings()), 384, false);
  const { w, h, data } = px;
  const score = new Float32Array(w * h);
  const L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) L[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const R = data[i * 4] / 255, G = data[i * 4 + 1] / 255, B = data[i * 4 + 2] / 255;
    const grad = Math.abs(L[i + 1] - L[i - 1]) + Math.abs(L[i + w] - L[i - w]);
    const blue = B - Math.max(R * 0.95, G * 0.9);
    const bright = L[i];
    const neutral = 1 - (Math.max(R, G, B) - Math.min(R, G, B));
    let s = 0;
    if (blue > 0.02 && bright > 0.25) s = 0.6 + blue * 2;
    if (bright > 0.62 && neutral > 0.8) s = Math.max(s, 0.6 + (bright - 0.62));
    if (bright > 0.35 && R > B && (R - B) < 0.35 && y < h * 0.5) s = Math.max(s, 0.45); // sunset skies
    s *= Math.max(0, 1 - grad * 12);
    s *= 1 - Math.max(0, y / h - 0.55) * 1.6;
    score[i] = s;
  }
  // grow from the top edge through sky-like pixels
  const mask = new Uint8Array(w * h);
  const stack: number[] = [];
  for (let x = 0; x < w; x++) for (let y = 0; y < Math.min(4, h); y++) { const i = y * w + x; if (score[i] > 0.4) { mask[i] = 1; stack.push(i); } }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w, y = (i / w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (mask[j] || score[j] < 0.35) continue;
      if (Math.abs(L[j] - L[i]) > 0.08) continue;
      mask[j] = 1; stack.push(j);
    }
  }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  const img = g.createImageData(w, h);
  for (let i = 0; i < w * h; i++) { const v = mask[i] ? 255 : 0; img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0);
  // soften the edge
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const go = out.getContext('2d')!;
  go.filter = 'blur(1.5px)';
  go.drawImage(c, 0, 0);
  return out;
}
