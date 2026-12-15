// Small DOM helpers and the icon set (Lucide, ISC licence).
import {
  createElement, Undo2, Redo2, WandSparkles, Crop, SlidersHorizontal, Images, Layers, Bandage, History, Share, Columns2,
  FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, Star, Flag, X, Check, Plus, Minus, Trash2, Info, Settings, Sun, Moon,
  Pipette, Circle, Brush, Eraser, Sparkles, PanelLeft, ZoomIn, Maximize, ChevronDown, ChevronRight, ChevronLeft, Ellipsis, Upload,
  Download, Copy, ClipboardPaste, Keyboard, Mountain, User, Eye, EyeOff, Square, Move, Palette, Spline, Droplet, Contrast, ListFilter,
  CircleHelp, RefreshCcw, Search, Camera, ScanEye, SquareDashed, Grid3x3, Blend, Bookmark, ArrowUpDown, Expand, CircleDot, Shapes,
  SunMedium, Aperture, Hand, Paintbrush, GalleryHorizontal, FolderPlus, Ruler, Scaling, CopyPlus, Lock, Wifi, WifiOff, Heart, Ban, Globe, Rows3, Menu, Image, Pencil,
} from 'lucide';

const ICONS: Record<string, any> = {
  undo: Undo2, redo: Redo2, wand: WandSparkles, crop: Crop, sliders: SlidersHorizontal, library: Images, layers: Layers,
  heal: Bandage, history: History, share: Share, compare: Columns2, flipH: FlipHorizontal2, flipV: FlipVertical2,
  rotL: RotateCcw, rotR: RotateCw, star: Star, flag: Flag, x: X, check: Check, plus: Plus, minus: Minus, trash: Trash2,
  info: Info, settings: Settings, sun: Sun, moon: Moon, pipette: Pipette, circle: Circle, brush: Brush, eraser: Eraser,
  sparkles: Sparkles, sidebar: PanelLeft, zoom: ZoomIn, fit: Maximize, down: ChevronDown, right: ChevronRight, left: ChevronLeft,
  more: Ellipsis, upload: Upload, download: Download, copy: Copy, paste: ClipboardPaste, keyboard: Keyboard, sky: Mountain,
  person: User, eye: Eye, eyeOff: EyeOff, square: Square, move: Move, palette: Palette, curve: Spline, droplet: Droplet,
  contrast: Contrast, filter: ListFilter, help: CircleHelp, reset: RefreshCcw, search: Search, camera: Camera, subject: ScanEye,
  linear: SquareDashed, grid: Grid3x3, blend: Blend, bookmark: Bookmark, sort: ArrowUpDown, expand: Expand, radial: CircleDot,
  looks: Shapes, light: SunMedium, aperture: Aperture, hand: Hand, paint: Paintbrush, strip: GalleryHorizontal, folder: FolderPlus,
  ruler: Ruler, scale: Scaling, copyPlus: CopyPlus, lock: Lock, wifi: Wifi, wifiOff: WifiOff, heart: Heart, ban: Ban, globe: Globe, rows: Rows3, menu: Menu, image: Image, pencil: Pencil,
};

export function icon(name: string, size = 20, stroke = 1.75): SVGElement {
  const node = ICONS[name] ?? Circle;
  const el = createElement(node) as unknown as SVGElement;
  el.setAttribute('width', String(size));
  el.setAttribute('height', String(size));
  el.setAttribute('stroke-width', String(stroke));
  el.setAttribute('aria-hidden', 'true');
  el.classList.add('ic');
  return el;
}

type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, any> & { class?: string; style?: string | Partial<CSSStyleDeclaration> };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') { if (typeof v === 'string') el.setAttribute('style', v); else Object.assign(el.style, v); }
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'html') el.innerHTML = v;
      else if (k in el && typeof v !== 'string') (el as any)[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  add(el, children);
  return el;
}

function add(el: Node, children: Child[]) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) add(el, c);
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
}

export const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T | null;
export const clear = (el: Element) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Tiny event emitter. */
export class Emitter<E extends Record<string, any>> {
  private m = new Map<keyof E, Set<(v: any) => void>>();
  on<K extends keyof E>(k: K, f: (v: E[K]) => void) { if (!this.m.has(k)) this.m.set(k, new Set()); this.m.get(k)!.add(f); return () => this.m.get(k)!.delete(f); }
  emit<K extends keyof E>(k: K, v?: E[K]) { this.m.get(k)?.forEach((f) => f(v)); }
}

export const PHONE_MQ = '(max-width: 760px), (orientation: portrait) and (max-width: 1024px)';
/** Phone or iPad-portrait layout: full-screen photo, tool bar at the bottom, controls in a sheet. */
export const isPhoneLayout = () => matchMedia(PHONE_MQ).matches;
export const isNarrow = () => matchMedia('(max-width: 560px)').matches;
export const isTouch = () => matchMedia('(pointer: coarse)').matches;
export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform) || /Mac OS/.test(navigator.userAgent);
export const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function debounce<T extends (...a: any[]) => void>(f: T, ms: number) {
  let t: any;
  return (...a: Parameters<T>) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); };
}

export function fmtBytes(n: number) {
  if (n < 1024) return n + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return n.toFixed(n < 10 ? 1 : 0) + ' ' + u[i];
}
