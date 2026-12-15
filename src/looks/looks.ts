// Built-in looks. Each is made only from the editor's own tools (light,
// colour, curves, colour mixer, grading, effects) and is applied with an
// Amount slider, so it can be dialled in or out.
import type { Settings, Pt } from '../edit/settings';
import type { Lut } from '../gl/params';

export interface LookDef { id: string; name: string; group: 'Colour' | 'Black & white'; settings: Partial<Settings> }

const c = (pts: [number, number][]): Pt[] => pts.map(([x, y]) => ({ x, y }));
const lin = c([[0, 0], [1, 1]]);
const curves = (rgb: Pt[], r = lin, g = lin, b = lin) => ({ rgb, r, g, b });
const w = (hue: number, sat: number, lum = 0) => ({ hue, sat, lum });
const z = { hue: 0, sat: 0, lum: 0 };
const grading = (sh = z, mid = z, hi = z, global = z, blending = 50, balance = 0) => ({ shadows: sh, midtones: mid, highlights: hi, global, blending, balance });
const hsl = (h: number[] = [], s: number[] = [], l: number[] = []) => ({ h: pad(h), s: pad(s), l: pad(l) });
const pad = (a: number[]) => Array.from({ length: 8 }, (_, i) => a[i] ?? 0);
const light = (o: Partial<Settings['light']>) => ({ exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, ...o });
const colour = (o: Partial<Settings['colour']>) => ({ warmth: 0, tint: 0, vibrance: 0, saturation: 0, wbPreset: '', ...o });
const detail = (o: Partial<Settings['detail']>) => ({ sharpen: 0, sharpenRadius: 1, sharpenDetail: 25, sharpenMasking: 0, clarity: 0, texture: 0, nrLuma: 0, nrColor: 0, vignette: 0, grain: 0, ...o });

export const LOOKS: LookDef[] = [
  {
    id: 'warm-portrait', name: 'Warm Portrait', group: 'Colour',
    settings: {
      light: light({ contrast: -6, shadows: 12, highlights: -10 }),
      colour: colour({ warmth: 9, tint: 3, vibrance: 8, saturation: -4 }),
      hsl: hsl([4, 3, 0, 0, 0, 0, 0, 0], [-6, -10, -8, -18, 0, -8, 0, 0], [6, 10, 0, 0, 0, 0, 0, 0]),
      curves: curves(c([[0, 0.03], [0.25, 0.25], [0.75, 0.78], [1, 0.98]])),
      grading: grading(w(30, 10), w(35, 8), w(45, 12)),
      detail: detail({ texture: -8, clarity: -4 }),
    },
  },
  {
    id: 'soft-pastel', name: 'Soft Pastel', group: 'Colour',
    settings: {
      light: light({ exposure: 0.15, contrast: -22, highlights: -20, shadows: 25, blacks: 15 }),
      colour: colour({ vibrance: -10, saturation: -14, warmth: 3 }),
      hsl: hsl([0, 0, -6, 10, 0, -6, 0, 0], [-6, -12, -20, -20, -10, -14, 0, 0], [6, 8, 12, 10, 6, 10, 0, 0]),
      curves: curves(c([[0, 0.12], [0.35, 0.38], [0.75, 0.8], [1, 0.95]])),
      grading: grading(w(200, 10, 4), w(330, 6), w(40, 10)),
    },
  },
  {
    id: 'faded-slide', name: 'Faded Slide', group: 'Colour',
    settings: {
      light: light({ contrast: 10, highlights: -15, blacks: 8 }),
      colour: colour({ vibrance: 12, saturation: -6, warmth: -4 }),
      curves: curves(c([[0, 0.1], [0.25, 0.2], [0.72, 0.78], [1, 0.95]]), lin, c([[0, 0.02], [1, 1]]), c([[0, 0.06], [1, 0.96]])),
      hsl: hsl([0, 0, 0, 12, 0, 6, 0, 0], [6, 0, -6, -10, 8, 10, 0, 0]),
      grading: grading(w(195, 16), z, w(50, 10)),
      detail: detail({ grain: 14 }),
    },
  },
  {
    id: 'cool-cinema', name: 'Cool Cinema', group: 'Colour',
    settings: {
      light: light({ contrast: 12, highlights: -18, shadows: 6, whites: -8 }),
      colour: colour({ warmth: -8, tint: -2, saturation: -10, vibrance: 6 }),
      hsl: hsl([0, -4, -10, 20, 0, 0, 0, 0], [0, 6, -14, -28, 10, 6, 0, 0], [0, 4, 0, -10, 0, -6, 0, 0]),
      curves: curves(c([[0, 0.04], [0.3, 0.26], [0.7, 0.74], [1, 0.97]])),
      grading: grading(w(190, 26, -3), w(200, 6), w(38, 18), z, 60, -10),
      detail: detail({ clarity: 6 }),
    },
  },
  {
    id: 'golden-hour', name: 'Golden Hour', group: 'Colour',
    settings: {
      light: light({ exposure: 0.08, contrast: 6, highlights: -12, shadows: 10 }),
      colour: colour({ warmth: 18, tint: 5, vibrance: 14 }),
      hsl: hsl([6, 6, -4, -8, 0, 0, 0, 0], [8, 12, 6, -10, -6, -10, 0, 0], [4, 8, 4, 0, 0, -4, 0, 0]),
      curves: curves(c([[0, 0.02], [0.5, 0.52], [1, 1]])),
      grading: grading(w(28, 14), w(38, 12), w(45, 22)),
      detail: detail({ vignette: -10 }),
    },
  },
  {
    id: 'muted-classic', name: 'Muted Classic', group: 'Colour',
    settings: {
      light: light({ contrast: 14, highlights: -22, shadows: 8 }),
      colour: colour({ saturation: -18, vibrance: -6, warmth: -2 }),
      hsl: hsl([0, -4, -8, 10, 0, -4, 0, 0], [-6, -14, -24, -30, -10, -18, -10, -10], [0, 0, -4, -8, 0, -10, 0, 0]),
      curves: curves(c([[0, 0.03], [0.25, 0.2], [0.75, 0.8], [1, 0.97]])),
      grading: grading(w(210, 8), z, w(45, 6)),
      detail: detail({ clarity: 8, grain: 8 }),
    },
  },
  {
    id: 'moody-green', name: 'Moody Green', group: 'Colour',
    settings: {
      light: light({ exposure: -0.15, contrast: 10, highlights: -26, shadows: -6, blacks: 6 }),
      colour: colour({ warmth: -6, tint: -6, saturation: -12 }),
      hsl: hsl([0, -6, -16, 12, 0, 0, 0, 0], [-10, -10, -20, -6, -20, -24, -20, -20], [0, 0, -10, -16, -10, -16, 0, 0]),
      curves: curves(c([[0, 0.06], [0.3, 0.24], [0.75, 0.72], [1, 0.92]])),
      grading: grading(w(150, 22), w(120, 6), w(55, 8), z, 55, -5),
      detail: detail({ vignette: -18, clarity: 10 }),
    },
  },
  {
    id: 'matte', name: 'Matte', group: 'Colour',
    settings: {
      light: light({ contrast: -10, highlights: -10 }),
      colour: colour({ saturation: -8 }),
      curves: curves(c([[0, 0.14], [0.3, 0.32], [0.7, 0.72], [1, 0.93]])),
      grading: grading(w(220, 6), z, w(40, 5)),
    },
  },
  {
    id: 'bw-high', name: 'High Contrast B&W', group: 'Black & white',
    settings: {
      light: light({ contrast: 35, highlights: -10, whites: 12, blacks: -18 }),
      colour: colour({ saturation: -100 }),
      hsl: hsl([], [], [10, 6, 4, -10, -16, -24, -10, 6]),
      curves: curves(c([[0, 0], [0.25, 0.16], [0.75, 0.86], [1, 1]])),
      detail: detail({ clarity: 18, grain: 10 }),
    },
  },
  {
    id: 'bw-soft', name: 'Soft B&W', group: 'Black & white',
    settings: {
      light: light({ contrast: -12, shadows: 18, highlights: -18, blacks: 10 }),
      colour: colour({ saturation: -100 }),
      hsl: hsl([], [], [12, 10, 6, 0, -4, -8, 0, 8]),
      curves: curves(c([[0, 0.07], [0.5, 0.52], [1, 0.96]])),
      grading: grading(z, z, z, w(35, 6)),
      detail: detail({ clarity: -10, grain: 6 }),
    },
  },
];

/** Read an Adobe/Resolve .cube 3D LUT. */
export function parseCube(text: string, name: string): Lut & { name: string } {
  let size = 0;
  let dmin = [0, 0, 0], dmax = [1, 1, 1];
  const vals: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const up = line.toUpperCase();
    if (up.startsWith('TITLE')) continue;
    if (up.startsWith('LUT_3D_SIZE')) { size = parseInt(line.split(/\s+/)[1]); continue; }
    if (up.startsWith('LUT_1D_SIZE')) throw new Error('1D LUTs are not supported, only 3D .cube files.');
    if (up.startsWith('DOMAIN_MIN')) { dmin = line.split(/\s+/).slice(1).map(Number); continue; }
    if (up.startsWith('DOMAIN_MAX')) { dmax = line.split(/\s+/).slice(1).map(Number); continue; }
    if (/^[A-Z_]/.test(up)) continue;
    const p = line.split(/\s+/).map(Number);
    if (p.length >= 3 && p.every((n) => !isNaN(n))) vals.push(p[0], p[1], p[2]);
  }
  if (!size || size < 2 || size > 128) throw new Error('This file is not a 3D .cube LUT.');
  if (vals.length !== size * size * size * 3) throw new Error('The LUT is incomplete.');
  const data = new Float32Array(size * size * size * 4);
  for (let i = 0, n = size ** 3; i < n; i++) {
    for (let k = 0; k < 3; k++) data[i * 4 + k] = (vals[i * 3 + k] - dmin[k]) / ((dmax[k] - dmin[k]) || 1);
    data[i * 4 + 3] = 1;
  }
  return { size, data, id: 'lut:' + name + ':' + size + ':' + vals.length, name };
}
