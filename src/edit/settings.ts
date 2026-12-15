// The edit of one photo: a plain JSON document applied on the fly to the
// untouched original. Everything the editor can change lives here.

export interface Pt { x: number; y: number }
export interface Wheel { hue: number; sat: number; lum: number }
export interface Stroke { size: number; feather: number; flow: number; erase: boolean; pts: number[] }

export type MaskOp = 'add' | 'subtract' | 'intersect';
export type MaskComponent =
  | { type: 'brush'; op: MaskOp; strokes: Stroke[] }
  | { type: 'linear'; op: MaskOp; x0: number; y0: number; x1: number; y1: number; invert: boolean }
  | { type: 'radial'; op: MaskOp; cx: number; cy: number; rx: number; ry: number; angle: number; feather: number; invert: boolean }
  | { type: 'ai'; op: MaskOp; kind: AiKind; blob: string; invert: boolean };
export type AiKind = 'subject' | 'sky' | 'people' | 'background';

export interface MaskAdjust {
  exposure: number; contrast: number; highlights: number; shadows: number; whites: number; blacks: number;
  warmth: number; tint: number; saturation: number;
  clarity: number; texture: number; sharpness: number; noise: number;
  curve: Pt[];
}
export interface Mask { id: string; name: string; components: MaskComponent[]; adjust: MaskAdjust; hidden?: boolean; invert?: boolean }

export interface HealSpot { x: number; y: number; r: number; sx: number; sy: number; mode: 'heal' | 'clone'; feather: number }

export interface LookRef { kind: 'builtin' | 'preset' | 'lut' | 'match'; id: string; name: string; amount: number; data?: Partial<Settings> }

export interface Settings {
  v: 1;
  light: { exposure: number; contrast: number; highlights: number; shadows: number; whites: number; blacks: number };
  colour: { warmth: number; tint: number; vibrance: number; saturation: number; wbPreset: string };
  hsl: { h: number[]; s: number[]; l: number[] };
  curves: { rgb: Pt[]; r: Pt[]; g: Pt[]; b: Pt[] };
  grading: { shadows: Wheel; midtones: Wheel; highlights: Wheel; global: Wheel; blending: number; balance: number };
  detail: {
    sharpen: number; sharpenRadius: number; sharpenDetail: number; sharpenMasking: number;
    clarity: number; texture: number; nrLuma: number; nrColor: number; vignette: number; grain: number;
  };
  geometry: {
    rot90: number; flipH: boolean; flipV: boolean; angle: number; vertical: number; horizontal: number;
    crop: { x: number; y: number; w: number; h: number }; aspect: string; portrait: boolean;
  };
  look: LookRef | null;
  masks: Mask[];
  heal: HealSpot[];
}

export const BANDS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
export const BAND_COLOURS = ['#e5484d', '#f2843a', '#f2c94c', '#46a758', '#3fc1c9', '#3e7bfa', '#8e5cf7', '#e05cc8'];

export const linearCurve = (): Pt[] => [{ x: 0, y: 0 }, { x: 1, y: 1 }];
const wheel = (): Wheel => ({ hue: 0, sat: 0, lum: 0 });

export function defaultMaskAdjust(): MaskAdjust {
  return {
    exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
    warmth: 0, tint: 0, saturation: 0, clarity: 0, texture: 0, sharpness: 0, noise: 0, curve: linearCurve(),
  };
}

export function defaultSettings(): Settings {
  return {
    v: 1,
    light: { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0 },
    colour: { warmth: 0, tint: 0, vibrance: 0, saturation: 0, wbPreset: 'As shot' },
    hsl: { h: Array(8).fill(0), s: Array(8).fill(0), l: Array(8).fill(0) },
    curves: { rgb: linearCurve(), r: linearCurve(), g: linearCurve(), b: linearCurve() },
    grading: { shadows: wheel(), midtones: wheel(), highlights: wheel(), global: wheel(), blending: 50, balance: 0 },
    detail: {
      sharpen: 0, sharpenRadius: 1, sharpenDetail: 25, sharpenMasking: 0,
      clarity: 0, texture: 0, nrLuma: 0, nrColor: 0, vignette: 0, grain: 0,
    },
    geometry: {
      rot90: 0, flipH: false, flipV: false, angle: 0, vertical: 0, horizontal: 0,
      crop: { x: 0, y: 0, w: 1, h: 1 }, aspect: 'free', portrait: false,
    },
    look: null,
    masks: [],
    heal: [],
  };
}

export const clone = <T>(v: T): T => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

/** Fill in anything missing (older saved edits, partial presets). */
export function normalize(s: Partial<Settings> | null | undefined): Settings {
  const d = defaultSettings();
  if (!s) return d;
  const out: any = clone(d);
  for (const k of Object.keys(d) as (keyof Settings)[]) {
    const v = (s as any)[k];
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && (d as any)[k] && typeof (d as any)[k] === 'object' && !Array.isArray((d as any)[k])) {
      out[k] = { ...(d as any)[k], ...clone(v) };
    } else out[k] = clone(v);
  }
  return out as Settings;
}

// ---------- Field metadata (ranges, labels, help) ----------

export interface Field { path: string; label: string; min: number; max: number; step: number; def?: number; fmt?: (v: number) => string; help?: string; centre?: boolean }

const signed = (v: number) => (v > 0 ? '+' : '') + Math.round(v);
const ev = (v: number) => (v > 0 ? '+' : '') + v.toFixed(2);

export const LIGHT_FIELDS: Field[] = [
  { path: 'light.exposure', label: 'Exposure', min: -5, max: 5, step: 0.01, fmt: ev, centre: true, help: 'Overall brightness, in stops. +1 doubles the light.' },
  { path: 'light.contrast', label: 'Contrast', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Difference between the light and dark parts.' },
  { path: 'light.highlights', label: 'Highlights', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Brightness of the bright areas. Lower it to bring back detail in skies.' },
  { path: 'light.shadows', label: 'Shadows', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Brightness of the dark areas. Raise it to open up shadows.' },
  { path: 'light.whites', label: 'Whites', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Sets the brightest point of the photo.' },
  { path: 'light.blacks', label: 'Blacks', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Sets the darkest point of the photo.' },
];

export const WB_FIELDS: Field[] = [
  { path: 'colour.warmth', label: 'Warmth', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'White balance (temperature): makes the photo cooler (blue) or warmer (yellow).' },
  { path: 'colour.tint', label: 'Tint', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Corrects a green or magenta cast.' },
];
export const SAT_FIELDS: Field[] = [
  { path: 'colour.vibrance', label: 'Vibrance', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Boosts muted colours more than ones that are already strong, and protects skin tones.' },
  { path: 'colour.saturation', label: 'Saturation', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Intensity of every colour equally. −100 is black and white.' },
];

export const DETAIL_FIELDS: Field[] = [
  { path: 'detail.clarity', label: 'Clarity', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Adds punch to mid-tones with local contrast. Negative softens.' },
  { path: 'detail.texture', label: 'Texture', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Brings out or smooths fine textures like skin, foliage and fabric.' },
  { path: 'detail.sharpen', label: 'Sharpening', min: 0, max: 150, step: 1, fmt: signed, help: 'Crispness of edges. Best judged at 100% zoom.' },
  { path: 'detail.nrLuma', label: 'Noise reduction', min: 0, max: 100, step: 1, fmt: signed, help: 'Smooths grainy noise from high ISO photos.' },
  { path: 'detail.nrColor', label: 'Colour noise', min: 0, max: 100, step: 1, fmt: signed, help: 'Removes coloured speckles in dark areas.' },
];
export const DETAIL_MORE: Field[] = [
  { path: 'detail.sharpenRadius', label: 'Radius', min: 0.5, max: 3, step: 0.1, fmt: (v) => v.toFixed(1), def: 1, help: 'Size of the edges sharpening works on.' },
  { path: 'detail.sharpenDetail', label: 'Detail', min: 0, max: 100, step: 1, fmt: signed, def: 25, help: 'How much the finest detail is sharpened.' },
  { path: 'detail.sharpenMasking', label: 'Masking', min: 0, max: 100, step: 1, fmt: signed, help: 'Limits sharpening to edges, keeping smooth areas like skin and sky clean.' },
  { path: 'detail.vignette', label: 'Vignette', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Darkens (−) or lightens (+) the corners.' },
  { path: 'detail.grain', label: 'Grain', min: 0, max: 100, step: 1, fmt: signed, help: 'Adds film-like grain.' },
];

export const GEOMETRY_FIELDS: Field[] = [
  { path: 'geometry.vertical', label: 'Vertical', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Fixes converging verticals, like buildings leaning back.' },
  { path: 'geometry.horizontal', label: 'Horizontal', min: -100, max: 100, step: 1, fmt: signed, centre: true, help: 'Fixes perspective when shot from the side.' },
];

export const MASK_FIELDS: Field[] = [
  { path: 'exposure', label: 'Exposure', min: -4, max: 4, step: 0.01, fmt: ev, centre: true },
  { path: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'whites', label: 'Whites', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'blacks', label: 'Blacks', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'warmth', label: 'Warmth', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'tint', label: 'Tint', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'saturation', label: 'Saturation', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'clarity', label: 'Clarity', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'texture', label: 'Texture', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'sharpness', label: 'Sharpness', min: -100, max: 100, step: 1, fmt: signed, centre: true },
  { path: 'noise', label: 'Noise reduction', min: 0, max: 100, step: 1, fmt: signed },
];

export function getPath(obj: any, path: string): any {
  let o = obj;
  for (const k of path.split('.')) o = o?.[k];
  return o;
}
export function setPath(obj: any, path: string, v: any) {
  const ks = path.split('.');
  let o = obj;
  for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]];
  o[ks[ks.length - 1]] = v;
}

const ALL_FIELDS = [...LIGHT_FIELDS, ...WB_FIELDS, ...SAT_FIELDS, ...DETAIL_FIELDS, ...DETAIL_MORE, ...GEOMETRY_FIELDS];
export const fieldFor = (path: string) => ALL_FIELDS.find((f) => f.path === path);

// ---------- Groups (copy/paste, presets, "edited" dots) ----------

export type Group = 'light' | 'wb' | 'colour' | 'hsl' | 'curves' | 'grading' | 'detail' | 'geometry' | 'look' | 'masks' | 'heal';
export const GROUPS: { id: Group; label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'wb', label: 'White balance' },
  { id: 'colour', label: 'Vibrance & saturation' },
  { id: 'hsl', label: 'Colour mixer (HSL)' },
  { id: 'curves', label: 'Tone curve' },
  { id: 'grading', label: 'Colour grading' },
  { id: 'detail', label: 'Detail & effects' },
  { id: 'look', label: 'Look' },
  { id: 'geometry', label: 'Crop & geometry' },
  { id: 'masks', label: 'Masks' },
  { id: 'heal', label: 'Healing' },
];

export function pickGroup(s: Settings, g: Group): any {
  switch (g) {
    case 'light': return s.light;
    case 'wb': return { warmth: s.colour.warmth, tint: s.colour.tint, wbPreset: s.colour.wbPreset };
    case 'colour': return { vibrance: s.colour.vibrance, saturation: s.colour.saturation };
    case 'hsl': return s.hsl;
    case 'curves': return s.curves;
    case 'grading': return s.grading;
    case 'detail': return s.detail;
    case 'geometry': return s.geometry;
    case 'look': return s.look;
    case 'masks': return s.masks;
    case 'heal': return s.heal;
  }
}

/** Copy the chosen groups from `src` into `dst` (returns a new object). */
export function applyGroups(dst: Settings, src: Settings, groups: Group[]): Settings {
  const out = clone(dst);
  const s = clone(src);
  for (const g of groups) {
    switch (g) {
      case 'light': out.light = s.light; break;
      case 'wb': out.colour.warmth = s.colour.warmth; out.colour.tint = s.colour.tint; out.colour.wbPreset = s.colour.wbPreset; break;
      case 'colour': out.colour.vibrance = s.colour.vibrance; out.colour.saturation = s.colour.saturation; break;
      case 'hsl': out.hsl = s.hsl; break;
      case 'curves': out.curves = s.curves; break;
      case 'grading': out.grading = s.grading; break;
      case 'detail': out.detail = s.detail; break;
      case 'geometry': out.geometry = s.geometry; break;
      case 'look': out.look = s.look; break;
      case 'masks': out.masks = s.masks; break;
      case 'heal': out.heal = s.heal; break;
    }
  }
  return out;
}

export function groupEdited(s: Settings, g: Group): boolean {
  const d = defaultSettings();
  return JSON.stringify(pickGroup(s, g)) !== JSON.stringify(pickGroup(d, g));
}

export function isEdited(s: Settings | null | undefined): boolean {
  if (!s) return false;
  return GROUPS.some((g) => groupEdited(s, g.id));
}

// ---------- History labels ----------

/** A short human label for the change from a → b ("Exposure +0.40"). */
export function describeChange(a: Settings, b: Settings): string {
  const changed: string[] = [];
  for (const f of ALL_FIELDS) {
    const va = getPath(a, f.path), vb = getPath(b, f.path);
    if (va !== vb) changed.push(`${f.label} ${f.fmt ? f.fmt(vb) : vb}`);
  }
  if (changed.length === 1) return changed[0];
  if (changed.length > 1) return 'Adjustments';
  for (const g of GROUPS) {
    if (JSON.stringify(pickGroup(a, g.id)) !== JSON.stringify(pickGroup(b, g.id))) return g.label;
  }
  return 'Edit';
}

export const ASPECTS: { id: string; label: string; r?: number }[] = [
  { id: 'free', label: 'Freeform' },
  { id: 'original', label: 'Original' },
  { id: '1:1', label: 'Square', r: 1 },
  { id: '4:5', label: '4:5', r: 4 / 5 },
  { id: '3:2', label: '3:2', r: 3 / 2 },
  { id: '2:3', label: '2:3', r: 2 / 3 },
  { id: '16:9', label: '16:9', r: 16 / 9 },
  { id: '5:7', label: '5:7', r: 5 / 7 },
];
