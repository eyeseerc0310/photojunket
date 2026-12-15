// Draws each mask (brush strokes, gradients, AI selections, combined with
// add / subtract / intersect) into a grey layer: white = selected.
import type { Mask, MaskComponent, Stroke } from '../edit/settings';
import { db } from '../db/db';

type Cnv = OffscreenCanvas | HTMLCanvasElement;
const mk = (w: number, h: number): Cnv => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
};
const ctx2 = (c: Cnv) => c.getContext('2d', { willReadFrequently: false }) as CanvasRenderingContext2D;

export const MASK_LONG = 1536;

interface CompCache { sig: string; c: Cnv; n: number; lastLen: number }

export class MaskRaster {
  w = 0; h = 0;
  private comps = new Map<string, CompCache>();
  private layers = new Map<string, { sig: string; c: Cnv }>();
  private ai = new Map<string, ImageBitmap>();

  setSize(srcW: number, srcH: number) {
    const s = MASK_LONG / Math.max(srcW, srcH);
    const w = Math.max(16, Math.round(srcW * s)), h = Math.max(16, Math.round(srcH * s));
    if (w !== this.w || h !== this.h) { this.w = w; this.h = h; this.comps.clear(); this.layers.clear(); }
  }

  async loadAi(masks: Mask[]) {
    for (const m of masks) for (const c of m.components) {
      if (c.type !== 'ai' || this.ai.has(c.blob)) continue;
      const b = await db.get<Blob>('blobs', c.blob);
      if (b) this.ai.set(c.blob, await createImageBitmap(b));
    }
  }
  putAi(id: string, bmp: ImageBitmap) { this.ai.set(id, bmp); }

  /** One grey canvas per mask, in mask order. */
  layersFor(masks: Mask[]): { layers: Cnv[]; keys: string[] } {
    const out: Cnv[] = [];
    const keys: string[] = [];
    masks.filter((m) => !m.hidden).slice(0, 8).forEach((m) => {
      const sigs = m.components.map((c, i) => this.compSig(c) + '#' + i);
      const sig = sigs.join('|') + (m.invert ? '|inv' : '');
      let L = this.layers.get(m.id);
      if (!L || L.sig !== sig) {
        const c = L?.c ?? mk(this.w, this.h);
        const g = ctx2(c);
        g.globalCompositeOperation = 'source-over';
        g.fillStyle = '#000';
        g.fillRect(0, 0, this.w, this.h);
        m.components.forEach((comp, i) => {
          const cc = this.component(m.id + ':' + i, comp);
          if (i === 0 && comp.op !== 'intersect') {
            if (comp.op === 'subtract') return; // nothing to subtract from
            g.globalCompositeOperation = 'lighten';
            g.drawImage(cc, 0, 0);
          } else if (comp.op === 'add') {
            g.globalCompositeOperation = 'lighten';
            g.drawImage(cc, 0, 0);
          } else if (comp.op === 'intersect') {
            g.globalCompositeOperation = 'multiply';
            g.drawImage(cc, 0, 0);
          } else {
            // result × (1 − c)
            const inv = this.scratch();
            const gi = ctx2(inv);
            gi.globalCompositeOperation = 'source-over';
            gi.fillStyle = '#fff'; gi.fillRect(0, 0, this.w, this.h);
            gi.globalCompositeOperation = 'difference';
            gi.drawImage(cc, 0, 0);
            g.globalCompositeOperation = 'multiply';
            g.drawImage(inv, 0, 0);
          }
        });
        if (m.invert) { g.globalCompositeOperation = 'difference'; g.fillStyle = '#fff'; g.fillRect(0, 0, this.w, this.h); }
        g.globalCompositeOperation = 'source-over';
        L = { sig, c };
        this.layers.set(m.id, L);
      }
      out.push(L.c);
      keys.push(m.id + '=' + sig);
    });
    return { layers: out, keys: keys.map((k) => k + '@' + this.w + 'x' + this.h) };
  }

  layerFor(id: string) { return this.layers.get(id)?.c ?? null; }

  private scratchC: Cnv | null = null;
  private scratch() {
    if (!this.scratchC || this.scratchC.width !== this.w || this.scratchC.height !== this.h) this.scratchC = mk(this.w, this.h);
    return this.scratchC;
  }

  private compSig(c: MaskComponent): string {
    if (c.type === 'brush') {
      const last = c.strokes[c.strokes.length - 1];
      let n = 0;
      for (const s of c.strokes) n += s.pts.length;
      return `b:${c.op}:${c.strokes.length}:${n}:${last ? last.pts[0] + ',' + last.pts[1] + ',' + last.size + last.erase : ''}`;
    }
    return JSON.stringify(c);
  }

  private component(key: string, comp: MaskComponent): Cnv {
    const sig = this.compSig(comp);
    let cc = this.comps.get(key);
    if (cc && cc.sig === sig) return cc.c;
    const c = cc?.c ?? mk(this.w, this.h);
    const g = ctx2(c);
    const W = this.w, H = this.h;
    if (comp.type === 'brush') {
      const strokes = comp.strokes;
      const last = strokes[strokes.length - 1];
      // live painting: only draw what was added to the last stroke
      if (cc && cc.n === strokes.length && last && cc.lastLen > 0 && cc.lastLen <= last.pts.length && cc.sig.startsWith(`b:${comp.op}:${strokes.length}:`)) {
        this.dabs(g, last, Math.max(0, cc.lastLen - 3));
      } else {
        g.globalCompositeOperation = 'source-over';
        g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
        for (const s of strokes) this.dabs(g, s, 0);
      }
      this.comps.set(key, { sig, c, n: strokes.length, lastLen: last?.pts.length ?? 0 });
      return c;
    }
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    if (comp.type === 'linear') {
      const gr = g.createLinearGradient(comp.x0 * W, comp.y0 * H, comp.x1 * W, comp.y1 * H);
      gr.addColorStop(0, comp.invert ? '#000' : '#fff');
      gr.addColorStop(1, comp.invert ? '#fff' : '#000');
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
    } else if (comp.type === 'radial') {
      if (comp.invert) { g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); }
      g.save();
      g.translate(comp.cx * W, comp.cy * H);
      g.rotate(comp.angle);
      g.scale(Math.max(1e-3, comp.rx * Math.max(W, H)), Math.max(1e-3, comp.ry * Math.max(W, H)));
      const gr = g.createRadialGradient(0, 0, 0, 0, 0, 1);
      const inner = comp.invert ? '#000' : '#fff', outer = comp.invert ? 'rgba(0,0,0,0)' : 'rgba(255,255,255,0)';
      const f = Math.min(0.999, Math.max(0, 1 - comp.feather));
      gr.addColorStop(0, inner); gr.addColorStop(f, inner); gr.addColorStop(1, outer);
      g.fillStyle = gr;
      g.beginPath(); g.arc(0, 0, 1, 0, Math.PI * 2); g.fill();
      g.restore();
    } else if (comp.type === 'ai') {
      const b = this.ai.get(comp.blob);
      if (b) {
        g.imageSmoothingQuality = 'high';
        g.drawImage(b, 0, 0, W, H);
        if (comp.invert) { g.globalCompositeOperation = 'difference'; g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.globalCompositeOperation = 'source-over'; }
      }
    }
    this.comps.set(key, { sig, c, n: 0, lastLen: 0 });
    return c;
  }

  private dabs(g: CanvasRenderingContext2D, s: Stroke, from: number) {
    const W = this.w, H = this.h, L = Math.max(W, H);
    const r = Math.max(0.5, (s.size / 2) * L);
    const inner = Math.max(0, Math.min(0.99, 1 - s.feather));
    const col = s.erase ? '0,0,0' : '255,255,255';
    g.globalCompositeOperation = 'source-over';
    const step = Math.max(0.7, r * 0.18);
    let px = -1, py = -1;
    const dab = (x: number, y: number, p: number) => {
      const a = Math.min(1, s.flow * (0.25 + 0.75 * p)) * 0.5;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(${col},${a})`);
      gr.addColorStop(inner, `rgba(${col},${a})`);
      gr.addColorStop(1, `rgba(${col},0)`);
      g.fillStyle = gr;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    };
    const pts = s.pts;
    for (let i = from; i + 2 < pts.length + 0; i += 3) {
      const x = pts[i] * W, y = pts[i + 1] * H, p = pts[i + 2];
      if (px < 0) { dab(x, y, p); px = x; py = y; continue; }
      const d = Math.hypot(x - px, y - py);
      if (d < step) continue;
      const n = Math.floor(d / step);
      for (let k = 1; k <= n; k++) dab(px + ((x - px) * k) / n, py + ((y - py) * k) / n, p);
      px = x; py = y;
    }
    if (from === 0 && pts.length === 3) dab(pts[0] * W, pts[1] * H, pts[2]);
  }
}
