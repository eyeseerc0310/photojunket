// Custom widgets: tone curve editor, colour wheel, histogram, straighten dial.
import { h, clamp } from '../ui/dom';
import type { Pt, Wheel } from '../edit/settings';
import { sampleCurve } from '../edit/math';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---------- Tone curve ----------

export function curveEditor(o: { get: () => Pt[]; colour: string; onInput: (p: Pt[]) => void; onCommit: (p: Pt[]) => void; under?: () => Pt[][] }) {
  const canvas = h('canvas');
  const box = h('div', { class: 'curve-box' }, canvas);
  let pts = o.get().map((p) => ({ ...p }));
  let drag = -1, lastTap = 0, lastIdx = -1;
  const size = () => { const r = box.getBoundingClientRect(); return { w: r.width, h: r.height }; };
  const draw = () => {
    const { w, h: hh } = size();
    if (!w) return;
    const d = devicePixelRatio || 1;
    canvas.width = Math.round(w * d); canvas.height = Math.round(hh * d);
    const g = canvas.getContext('2d')!;
    g.scale(d, d);
    g.clearRect(0, 0, w, hh);
    g.strokeStyle = css('--sep');
    g.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      g.beginPath(); g.moveTo((w * i) / 4, 0); g.lineTo((w * i) / 4, hh); g.stroke();
      g.beginPath(); g.moveTo(0, (hh * i) / 4); g.lineTo(w, (hh * i) / 4); g.stroke();
    }
    g.beginPath(); g.moveTo(0, hh); g.lineTo(w, 0); g.strokeStyle = css('--text-3'); g.setLineDash([3, 4]); g.stroke(); g.setLineDash([]);
    for (const u of o.under?.() ?? []) {
      const s = sampleCurve(u, 128);
      g.beginPath();
      for (let i = 0; i < 128; i++) { const x = (i / 127) * w, y = hh - s[i] * hh; i ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.strokeStyle = css('--text-3'); g.lineWidth = 1; g.stroke();
    }
    const s = sampleCurve(pts, 256);
    g.beginPath();
    for (let i = 0; i < 256; i++) { const x = (i / 255) * w, y = hh - s[i] * hh; i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.strokeStyle = o.colour; g.lineWidth = 2; g.stroke();
    for (const p of pts) {
      g.beginPath(); g.arc(p.x * w, hh - p.y * hh, 5.5, 0, Math.PI * 2);
      g.fillStyle = css('--bg-2'); g.fill(); g.strokeStyle = o.colour; g.lineWidth = 2; g.stroke();
    }
  };
  const at = (e: PointerEvent) => {
    const r = box.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp(1 - (e.clientY - r.top) / r.height, 0, 1) };
  };
  const hit = (p: Pt) => {
    const { w, h: hh } = size();
    const tol = (matchMedia('(pointer: coarse)').matches ? 22 : 12);
    let best = -1, bd = Infinity;
    pts.forEach((q, i) => { const d = Math.hypot((q.x - p.x) * w, (q.y - p.y) * hh); if (d < tol && d < bd) { bd = d; best = i; } });
    return best;
  };
  box.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const p = at(e);
    let i = hit(p);
    const now = performance.now();
    if (i >= 0 && i === lastIdx && now - lastTap < 320) {
      // double-tap a point to remove it (the end points stay)
      if (i > 0 && i < pts.length - 1 || pts.length > 2) { pts.splice(i, 1); draw(); o.onCommit(pts.map((q) => ({ ...q }))); }
      lastTap = 0; lastIdx = -1;
      return;
    }
    lastTap = now; lastIdx = i;
    if (i < 0) {
      pts.push(p); pts.sort((a, b) => a.x - b.x); i = pts.indexOf(p); lastIdx = i;
      o.onInput(pts.map((q) => ({ ...q })));
    }
    drag = i;
    box.setPointerCapture(e.pointerId);
    draw();
  });
  box.addEventListener('pointermove', (e) => {
    if (drag < 0) return;
    const p = at(e);
    const lo = drag > 0 ? pts[drag - 1].x + 0.01 : 0, hi = drag < pts.length - 1 ? pts[drag + 1].x - 0.01 : 1;
    pts[drag] = { x: clamp(p.x, lo, hi), y: p.y };
    draw();
    o.onInput(pts.map((q) => ({ ...q })));
  });
  const end = () => { if (drag >= 0) { drag = -1; o.onCommit(pts.map((q) => ({ ...q }))); } };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
  new ResizeObserver(draw).observe(box);
  return { el: box, sync() { pts = o.get().map((p) => ({ ...p })); draw(); }, draw };
}

// ---------- Colour wheel ----------

function hueRgb(hue: number) {
  const hh = (((hue % 360) + 360) % 360) / 60, x = 1 - Math.abs((hh % 2) - 1);
  const [r, g, b] = hh < 1 ? [1, x, 0] : hh < 2 ? [x, 1, 0] : hh < 3 ? [0, 1, x] : hh < 4 ? [0, x, 1] : hh < 5 ? [x, 0, 1] : [1, 0, x];
  return [r, g, b];
}

let wheelImg: ImageData | null = null;
function wheelPixels(n: number) {
  if (wheelImg && wheelImg.width === n) return wheelImg;
  const img = new ImageData(n, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const dx = (x + 0.5) / n * 2 - 1, dy = (y + 0.5) / n * 2 - 1;
    const r = Math.hypot(dx, dy);
    const i = (y * n + x) * 4;
    if (r > 1) { img.data[i + 3] = 0; continue; }
    const hue = (Math.atan2(-dy, dx) * 180) / Math.PI;
    const [cr, cg, cb] = hueRgb(hue);
    const s = Math.min(1, r) * 0.85;
    img.data[i] = 255 * (0.5 + (cr - 0.5) * s); img.data[i + 1] = 255 * (0.5 + (cg - 0.5) * s); img.data[i + 2] = 255 * (0.5 + (cb - 0.5) * s);
    img.data[i + 3] = 255 * Math.min(1, (1 - r) * n * 0.5);
  }
  wheelImg = img;
  return img;
}

export function colourWheel(o: { get: () => Wheel; onInput: (w: Wheel) => void; onCommit: (w: Wheel) => void }) {
  const canvas = h('canvas', { width: 160, height: 160 });
  canvas.getContext('2d')!.putImageData(wheelPixels(160), 0, 0);
  const puck = h('div', { class: 'puck' });
  const el = h('div', { class: 'wheel', title: 'Drag to tint. Double-tap to reset.' }, canvas, puck);
  let w = { ...o.get() };
  let on = false, lastTap = 0;
  const place = () => {
    const a = (w.hue * Math.PI) / 180, r = w.sat / 100;
    puck.style.left = 50 + Math.cos(a) * r * 50 + '%';
    puck.style.top = 50 - Math.sin(a) * r * 50 + '%';
    const [cr, cg, cb] = hueRgb(w.hue);
    const s = r * 0.85;
    puck.style.background = `rgb(${255 * (0.5 + (cr - 0.5) * s)},${255 * (0.5 + (cg - 0.5) * s)},${255 * (0.5 + (cb - 0.5) * s)})`;
  };
  const set = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    const dx = ((e.clientX - r.left) / r.width) * 2 - 1, dy = ((e.clientY - r.top) / r.height) * 2 - 1;
    let rad = Math.min(1, Math.hypot(dx, dy));
    if (e.shiftKey) rad *= 0.5;
    w = { ...w, hue: Math.round(((Math.atan2(-dy, dx) * 180) / Math.PI + 360) % 360), sat: Math.round(rad * 100) };
    place();
    o.onInput({ ...w });
  };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const now = performance.now();
    if (now - lastTap < 300) { w = { ...w, hue: 0, sat: 0 }; place(); o.onCommit({ ...w }); lastTap = 0; return; }
    lastTap = now;
    on = true; el.setPointerCapture(e.pointerId); set(e);
  });
  el.addEventListener('pointermove', (e) => { if (on) set(e); });
  const end = () => { if (on) { on = false; o.onCommit({ ...w }); } };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  place();
  return { el, sync() { w = { ...o.get() }; place(); } };
}

// ---------- Histogram ----------

export function histogram() {
  const canvas = h('canvas', { class: 'histo' });
  let last: Uint32Array[] | null = null;
  const draw = (bins?: Uint32Array[]) => {
    if (bins) last = bins;
    if (!last) return;
    const r = canvas.getBoundingClientRect();
    if (!r.width) return;
    const d = devicePixelRatio || 1;
    canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d);
    const g = canvas.getContext('2d')!;
    const W = canvas.width, H = canvas.height;
    g.clearRect(0, 0, W, H);
    let max = 1;
    for (const b of last.slice(0, 3)) for (let i = 2; i < 254; i++) max = Math.max(max, b[i]);
    const plot = (b: Uint32Array, col: string, mode: GlobalCompositeOperation) => {
      g.globalCompositeOperation = mode;
      g.beginPath(); g.moveTo(0, H);
      for (let i = 0; i < 256; i++) g.lineTo((i / 255) * W, H - Math.min(1, Math.sqrt(b[i] / max)) * H * 0.95);
      g.lineTo(W, H); g.closePath(); g.fillStyle = col; g.fill();
    };
    const dark = getComputedStyle(document.documentElement).colorScheme.includes('dark') || matchMedia('(prefers-color-scheme: dark)').matches && !document.documentElement.dataset.theme;
    const mode: GlobalCompositeOperation = dark ? 'lighter' : 'multiply';
    if (dark) { plot(last[0], 'rgba(255,60,60,0.55)', mode); plot(last[1], 'rgba(60,220,90,0.55)', mode); plot(last[2], 'rgba(70,120,255,0.6)', mode); }
    else { plot(last[0], 'rgba(255,90,90,0.55)', 'source-over'); plot(last[1], 'rgba(60,200,90,0.45)', mode); plot(last[2], 'rgba(70,120,255,0.45)', mode); }
    g.globalCompositeOperation = 'source-over';
    g.beginPath();
    for (let i = 0; i < 256; i++) { const y = H - Math.min(1, Math.sqrt(last[3][i] / max)) * H * 0.95; i ? g.lineTo((i / 255) * W, y) : g.moveTo(0, y); }
    g.strokeStyle = dark ? 'rgba(255,255,255,0.7)' : 'rgba(0,0,0,0.5)'; g.lineWidth = 1 * d; g.stroke();
  };
  new ResizeObserver(() => draw()).observe(canvas);
  return { el: canvas, draw };
}

export function computeHistogram(data: Uint8Array) {
  const r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256), l = new Uint32Array(256);
  let clipHi = 0, clipLo = 0;
  for (let i = 0; i < data.length; i += 4) {
    const R = data[i], G = data[i + 1], B = data[i + 2];
    r[R]++; g[G]++; b[B]++;
    l[Math.round(0.2126 * R + 0.7152 * G + 0.0722 * B)]++;
    if (R >= 254 || G >= 254 || B >= 254) clipHi++;
    if (R <= 1 && G <= 1 && B <= 1) clipLo++;
  }
  const n = data.length / 4;
  return { bins: [r, g, b, l], clipHi: clipHi / n, clipLo: clipLo / n };
}

// ---------- Straighten dial ----------

export function dial(o: { get: () => number; min: number; max: number; onInput: (v: number) => void; onCommit: (v: number) => void }) {
  const canvas = h('canvas');
  const val = h('div', { class: 'val' });
  const el = h('div', { class: 'dial', title: 'Drag to straighten. Double-tap to reset.' }, canvas, h('div', { class: 'needle' }), val);
  let v = o.get();
  let drag: { x: number; v: number } | null = null, lastTap = 0;
  const pxPerDeg = 9;
  const draw = () => {
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    const d = devicePixelRatio || 1;
    canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d);
    const g = canvas.getContext('2d')!;
    g.scale(d, d);
    const cx = r.width / 2;
    g.clearRect(0, 0, r.width, r.height);
    for (let a = Math.ceil(o.min); a <= o.max; a++) {
      const x = cx + (a - v) * pxPerDeg;
      if (x < -2 || x > r.width + 2) continue;
      const major = a % 5 === 0;
      g.fillStyle = css(major ? '--text-2' : '--text-3');
      g.fillRect(x - 0.5, major ? 20 : 26, 1, major ? 22 : 12);
      if (a % 15 === 0) { g.font = '10px ' + css('--font'); g.textAlign = 'center'; g.fillText(String(a) + '°', x, 52 - 2); }
    }
    const fade = g.createLinearGradient(0, 0, r.width, 0);
    const bgc = css('--bg-2') || '#000';
    fade.addColorStop(0, bgc); fade.addColorStop(0.15, 'transparent'); fade.addColorStop(0.85, 'transparent'); fade.addColorStop(1, bgc);
    g.globalAlpha = 0.6; g.fillStyle = fade; g.fillRect(0, 0, r.width, r.height); g.globalAlpha = 1;
    val.textContent = (v > 0 ? '+' : '') + v.toFixed(1) + '°';
  };
  el.addEventListener('pointerdown', (e) => {
    const now = performance.now();
    if (now - lastTap < 300) { v = 0; draw(); o.onCommit(0); lastTap = 0; return; }
    lastTap = now;
    drag = { x: e.clientX, v }; el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', (e) => {
    if (!drag) return;
    v = clamp(Math.round((drag.v - (e.clientX - drag.x) / pxPerDeg) * 10) / 10, o.min, o.max);
    draw(); o.onInput(v);
  });
  const end = () => { if (drag) { drag = null; o.onCommit(v); } };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  new ResizeObserver(draw).observe(el);
  return { el, sync() { v = o.get(); draw(); } };
}
