// WebGL2 renderer. One instance draws every view (editor, compare, looks
// thumbnails, export tiles). Work happens in source space on 16-bit float
// textures; only the part of the photo that is visible is processed, at the
// resolution it is shown at.
import { VERT, DEVELOP, BLUR, LOCAL, FINAL, COPY } from './shaders';
import type { Params, Lut } from './params';
import { outputToSource, apply, frameSize, type Geo } from '../edit/math';

type Prog = { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
interface Tex { tex: WebGLTexture; fb: WebGLFramebuffer; w: number; h: number }

export interface Source {
  id: string;
  w: number; h: number;
  tex: WebGLTexture;
  linear: boolean;
  maskTex: WebGLTexture | null; maskW: number; maskH: number; maskKey: string; maskKeys: string[];
  spotsTex: WebGLTexture | null; spotsKey: string;
  low: Tex | null; lowKey: string;
}

export interface Job {
  source: Source;
  params: Params;
  geo: Geo;
  view: { x: number; y: number; w: number; h: number };  // where the whole output lands, in target px (top-left origin)
  target: { fb: WebGLFramebuffer | null; w: number; h: number };
  clip?: { x: number; y: number; w: number; h: number }; // scissor, target px top-left origin
  quality?: number;          // 1 = full, < 1 faster while dragging
  before?: 'none' | 'all' | 'split';
  split?: number;
  clipWarn?: boolean;
  maskShow?: number;
  maskTint?: [number, number, number];
  bg?: [number, number, number];
  outSharpen?: number;
  p3?: boolean;
}

export class Renderer {
  gl: WebGL2RenderingContext;
  canvas: HTMLCanvasElement | OffscreenCanvas;
  floatFmt: number;
  floatOk: boolean;
  maxTex: number;
  private progs: Record<string, Prog> = {};
  private vao: WebGLVertexArrayObject;
  private pool = new Map<string, Tex>();
  private curvesTex: WebGLTexture;
  private curveKey = '';
  private lutTex: WebGLTexture;
  private lutId = '';
  private dummyArr: WebGLTexture;
  private dummySpots: WebGLTexture;
  lost = false;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 is not available on this device.');
    this.gl = gl;
    this.floatOk = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('OES_texture_float_linear');
    this.floatFmt = this.floatOk ? gl.RGBA16F : gl.RGBA8;
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    (canvas as HTMLCanvasElement).addEventListener?.('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });

    this.progs.develop = this.program(DEVELOP);
    this.progs.blur = this.program(BLUR);
    this.progs.local = this.program(LOCAL);
    this.progs.final = this.program(FINAL);
    this.progs.copy = this.program(COPY);

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.curvesTex = gl.createTexture()!;
    this.lutTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, 2, 2, 2, 0, gl.RGBA, gl.FLOAT, new Float32Array(32));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.dummyArr = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.dummyArr);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, 1, 1, 8, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(8));
    this.dummySpots = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.dummySpots);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 2, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(8));
    this.nearest(gl.TEXTURE_2D);
  }

  private nearest(target: number) {
    const gl = this.gl;
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  private linearFilter(target: number, mip = false) {
    const gl = this.gl;
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  }

  private program(frag: string): Prog {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program: ' + gl.getProgramInfoLog(p));
    const u: Record<string, WebGLUniformLocation | null> = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i)!;
      const name = info.name.replace(/\[0\]$/, '');
      u[name] = gl.getUniformLocation(p, info.name);
    }
    return { p, u };
  }

  // ---------- sources ----------

  /** Upload an 8-bit image (JPEG/PNG/HEIC). The GPU turns its sRGB values into linear light as it samples. */
  sourceFromImage(id: string, img: TexImageSource & { width: number; height: number }): Source {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.linearFilter(gl.TEXTURE_2D, true);
    return this.mkSource(id, img.width, img.height, tex, false);
  }

  /** Upload linear 16-bit RGB (decoded RAW). */
  sourceFromLinear(id: string, w: number, h: number, data: Uint16Array, scale = 1 / 65535): Source {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const levels = this.floatOk ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, w, h);
    const rows = Math.max(1, Math.floor((4 << 20) / (w * 16)));
    const buf = new Float32Array(w * rows * 4);
    for (let y = 0; y < h; y += rows) {
      const n = Math.min(rows, h - y);
      for (let i = 0, j = y * w * 3; i < n * w; i++, j += 3) {
        buf[i * 4] = data[j] * scale; buf[i * 4 + 1] = data[j + 1] * scale; buf[i * 4 + 2] = data[j + 2] * scale; buf[i * 4 + 3] = 1;
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, w, n, gl.RGBA, gl.FLOAT, buf.subarray(0, n * w * 4));
    }
    if (levels > 1) gl.generateMipmap(gl.TEXTURE_2D);
    this.linearFilter(gl.TEXTURE_2D, levels > 1);
    return this.mkSource(id, w, h, tex, true);
  }

  private mkSource(id: string, w: number, h: number, tex: WebGLTexture, linear: boolean): Source {
    return { id, w, h, tex, linear, maskTex: null, maskW: 0, maskH: 0, maskKey: '', maskKeys: [], spotsTex: null, spotsKey: '', low: null, lowKey: '' };
  }

  disposeSource(s: Source) {
    const gl = this.gl;
    gl.deleteTexture(s.tex);
    if (s.maskTex) gl.deleteTexture(s.maskTex);
    if (s.spotsTex) gl.deleteTexture(s.spotsTex);
    if (s.low) { gl.deleteTexture(s.low.tex); gl.deleteFramebuffer(s.low.fb); }
  }

  /** Upload mask layers (grey canvases, white = selected); only layers whose key changed are sent. */
  setMasks(s: Source, layers: (TexImageSource & { width: number; height: number })[], keys: string[]) {
    const gl = this.gl;
    const key = keys.join(';');
    if (s.maskKey === key) return;
    s.maskKey = key;
    if (!layers.length) return;
    const w = layers[0].width, h = layers[0].height;
    if (!s.maskTex || s.maskW !== w || s.maskH !== h) {
      if (s.maskTex) gl.deleteTexture(s.maskTex);
      s.maskTex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, s.maskTex);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, w, h, 8);
      this.linearFilter(gl.TEXTURE_2D_ARRAY);
      s.maskW = w; s.maskH = h;
      s.maskKeys = [];
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, s.maskTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    layers.slice(0, 8).forEach((c, i) => {
      if (s.maskKeys[i] === keys[i]) return;
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, w, h, 1, gl.RED, gl.UNSIGNED_BYTE, c);
      s.maskKeys[i] = keys[i];
    });
  }

  /** Replace one mask layer (live brushing). */
  setMaskLayer(s: Source, i: number, c: TexImageSource) {
    const gl = this.gl;
    if (!s.maskTex) return;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, s.maskTex);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, s.maskW, s.maskH, 1, gl.RED, gl.UNSIGNED_BYTE, c);
  }

  private setLut(lut: Lut | null) {
    const gl = this.gl;
    if (!lut || lut.id === this.lutId) return;
    this.lutId = lut.id;
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, lut.size, lut.size, lut.size, 0, gl.RGBA, gl.FLOAT, lut.data);
    this.linearFilter(gl.TEXTURE_3D);
  }

  private setCurves(p: Params) {
    const gl = this.gl;
    if (p.curveKey === this.curveKey) return;
    this.curveKey = p.curveKey;
    gl.bindTexture(gl.TEXTURE_2D, this.curvesTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 256, p.curveRows, 0, gl.RGBA, gl.FLOAT, p.curves);
    this.linearFilter(gl.TEXTURE_2D);
  }

  private setSpots(s: Source, p: Params) {
    const gl = this.gl;
    if (!p.spotCount) return;
    if (s.spotsKey === p.spotsKey && s.spotsTex) return;
    s.spotsKey = p.spotsKey;
    if (!s.spotsTex) s.spotsTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, s.spotsTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, p.spots.length / 4, 1, 0, gl.RGBA, gl.FLOAT, p.spots);
    this.nearest(gl.TEXTURE_2D);
  }

  // ---------- targets ----------

  private target(name: string, w: number, h: number, fmt = this.floatFmt): Tex {
    const gl = this.gl;
    const k = name;
    const t = this.pool.get(k);
    if (t && t.w === w && t.h === h) return t;
    if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
    this.linearFilter(gl.TEXTURE_2D);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const nt = { tex, fb, w, h };
    this.pool.set(k, nt);
    return nt;
  }

  /** Free the big work textures (after an export). */
  trim() {
    const gl = this.gl;
    for (const [k, t] of this.pool) if (k.startsWith('x')) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); this.pool.delete(k); }
  }

  private bindTex(unit: number, target: number, tex: WebGLTexture) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, tex);
  }

  private draw(fb: WebGLFramebuffer | null, w: number, h: number) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, w, h);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private develop(src: Source, p: Params, region: number[], out: Tex, lod: number, bypass: boolean) {
    const gl = this.gl;
    const { p: prog, u } = this.progs.develop;
    gl.useProgram(prog);
    this.bindTex(0, gl.TEXTURE_2D, src.tex); gl.uniform1i(u.uSrc, 0);
    this.bindTex(1, gl.TEXTURE_2D, p.spotCount && src.spotsTex ? src.spotsTex : this.dummySpots); gl.uniform1i(u.uSpots, 1);
    this.bindTex(2, gl.TEXTURE_2D_ARRAY, p.maskCount && src.maskTex ? src.maskTex : this.dummyArr); gl.uniform1i(u.uMasks, 2);
    this.bindTex(3, gl.TEXTURE_2D, this.curvesTex); gl.uniform1i(u.uCurves, 3);
    this.bindTex(4, gl.TEXTURE_3D, this.lutTex); gl.uniform1i(u.uLut, 4);
    gl.uniform4fv(u.uRegion, region);
    gl.uniform2f(u.uSrcSize, src.w, src.h);
    gl.uniform1f(u.uLod, lod);
    gl.uniform1i(u.uBypass, bypass ? 1 : 0);
    gl.uniform1i(u.uSpotCount, p.spotCount);
    gl.uniform3fv(u.uGain, p.gain);
    gl.uniform4fv(u.uTone, p.tone);
    gl.uniform4fv(u.uTone2, p.tone2);
    gl.uniform1i(u.uMaskCount, src.maskTex ? p.maskCount : 0);
    gl.uniform4fv(u.uMTone, p.mTone);
    gl.uniform4fv(u.uMTone2, p.mTone2);
    gl.uniform3fv(u.uMWb, p.mWb);
    gl.uniform1f(u.uCurveRows, p.curveRows);
    gl.uniform4fv(u.uCurveOn, p.curveOn);
    gl.uniform4fv(u.uHsl, p.hsl);
    gl.uniform1i(u.uHslOn, p.hslOn);
    gl.uniform2fv(u.uSat, p.sat);
    gl.uniform4fv(u.uGrade, p.grade);
    gl.uniform2fv(u.uGradeBlend, p.gradeBlend);
    gl.uniform1i(u.uLutOn, p.lut && p.lutAmount > 0 ? 1 : 0);
    gl.uniform2f(u.uLutParam, p.lut?.size ?? 2, p.lutAmount);
    this.draw(out.fb, out.w, out.h);
  }

  private blur(inp: Tex, tmp: Tex, out: Tex, sigma: number) {
    const gl = this.gl;
    const { p, u } = this.progs.blur;
    gl.useProgram(p);
    gl.uniform1i(u.uTex, 0);
    gl.uniform1f(u.uSigma, sigma);
    this.bindTex(0, gl.TEXTURE_2D, inp.tex);
    gl.uniform2f(u.uDir, 1 / inp.w, 0);
    this.draw(tmp.fb, tmp.w, tmp.h);
    this.bindTex(0, gl.TEXTURE_2D, tmp.tex);
    gl.uniform2f(u.uDir, 0, 1 / tmp.h);
    this.draw(out.fb, out.w, out.h);
  }

  /** Whole-photo low-resolution blurred version, used by Clarity so preview and export agree. */
  private lowFor(src: Source, p: Params): Tex {
    const gl = this.gl;
    const key = p.key + '|' + src.maskKey;
    if (src.low && src.lowKey === key) return src.low;
    const long = 384;
    const sc = long / Math.max(src.w, src.h);
    const w = Math.max(8, Math.round(src.w * sc)), h = Math.max(8, Math.round(src.h * sc));
    if (!src.low || src.low.w !== w || src.low.h !== h) {
      if (src.low) { gl.deleteTexture(src.low.tex); gl.deleteFramebuffer(src.low.fb); }
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, this.floatFmt, w, h);
      this.linearFilter(gl.TEXTURE_2D);
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      src.low = { tex, fb, w, h };
    }
    const d = this.target('lowD', w, h), t = this.target('lowT', w, h);
    this.develop(src, p, [0, 0, 1, 1], d, Math.max(0, Math.log2(1 / sc)), false);
    this.blur(d, t, src.low, 0.018 * long);
    src.lowKey = key;
    return src.low;
  }

  /** Render one view of a photo into a target. */
  render(job: Job) {
    const gl = this.gl;
    if (this.lost) return;
    const { source: src, params: p, geo } = job;
    this.setCurves(p);
    this.setSpots(src, p);
    this.setLut(p.lut);
    const T = job.target;
    const clip = job.clip ?? { x: 0, y: 0, w: T.w, h: T.h };
    const v = job.view;
    // visible part of the output, in output uv
    const vx0 = Math.max(clip.x, v.x), vy0 = Math.max(clip.y, v.y);
    const vx1 = Math.min(clip.x + clip.w, v.x + v.w), vy1 = Math.min(clip.y + clip.h, v.y + v.h);
    const bg = job.bg ?? [0, 0, 0];
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(clip.x, T.h - clip.y - clip.h, clip.w, clip.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.fb);
    gl.viewport(0, 0, T.w, T.h);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.SCISSOR_TEST);
    if (vx1 <= vx0 || vy1 <= vy0) return;
    const M = outputToSource(src.w, src.h, geo);
    const ou = [(vx0 - v.x) / v.w, (vy0 - v.y) / v.h, (vx1 - v.x) / v.w, (vy1 - v.y) / v.h];
    let sx0 = 1, sy0 = 1, sx1 = 0, sy1 = 0;
    const steps = 4;
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps; j++) {
      if (i > 0 && i < steps && j > 0 && j < steps) continue;
      const [x, y] = apply(M, ou[0] + ((ou[2] - ou[0]) * i) / steps, ou[1] + ((ou[3] - ou[1]) * j) / steps);
      sx0 = Math.min(sx0, x); sy0 = Math.min(sy0, y); sx1 = Math.max(sx1, x); sy1 = Math.max(sy1, y);
    }
    sx0 = Math.max(0, sx0); sy0 = Math.max(0, sy0); sx1 = Math.min(1, sx1); sy1 = Math.min(1, sy1);
    if (sx1 <= sx0 || sy1 <= sy0) return;

    // resolution: target pixels per source pixel (approx.)
    const fs = frameSize(src.w, src.h, geo.rot90);
    const outPxW = geo.crop.w * fs.w;
    let scale = Math.min(1, (v.w / outPxW) * (job.quality ?? 1) * 1.05);
    const limit = Math.min(this.maxTex, 8192);
    const maxPx = 24e6;
    const margin = 24;
    let ww = 0, hh = 0;
    for (let k = 0; k < 8; k++) {
      ww = Math.ceil(((sx1 - sx0) * src.w * scale + 2 * margin) / 32) * 32;
      hh = Math.ceil(((sy1 - sy0) * src.h * scale + 2 * margin) / 32) * 32;
      if (ww <= limit && hh <= limit && ww * hh <= maxPx) break;
      scale *= 0.7;
    }
    // region in source uv matching the work texture exactly
    const cx = (sx0 + sx1) / 2, cy = (sy0 + sy1) / 2;
    const rw = ww / scale / src.w, rh = hh / scale / src.h;
    const region = [cx - rw / 2, cy - rh / 2, rw, rh];
    const lod = Math.max(0, Math.log2(1 / scale) - 0.25);

    const D = this.target('xD', ww, hh);
    this.develop(src, p, region, D, lod, false);
    let img = D;
    if (p.needsLocal) {
      let Mt = D;
      if (p.needsMid) {
        const tmp = this.target('xT', ww, hh);
        Mt = this.target('xM', ww, hh);
        const sigma = Math.max(0.6, 0.0012 * Math.max(src.w, src.h) * scale);
        this.blur(D, tmp, Mt, Math.min(sigma, 30));
      }
      const low = p.needsLow ? this.lowFor(src, p) : D;
      const L = this.target('xL', ww, hh);
      const { p: prog, u } = this.progs.local;
      gl.useProgram(prog);
      this.bindTex(0, gl.TEXTURE_2D, D.tex); gl.uniform1i(u.uDev, 0);
      this.bindTex(1, gl.TEXTURE_2D, Mt.tex); gl.uniform1i(u.uMid, 1);
      this.bindTex(2, gl.TEXTURE_2D, low.tex); gl.uniform1i(u.uLow, 2);
      this.bindTex(3, gl.TEXTURE_2D_ARRAY, p.maskCount && src.maskTex ? src.maskTex : this.dummyArr); gl.uniform1i(u.uMasks, 3);
      gl.uniform4fv(u.uRegion, region);
      gl.uniform2f(u.uTexel, 1 / ww, 1 / hh);
      gl.uniform4f(u.uDetail, p.detail[0], p.detail[1], p.detail[2], Math.max(0.5, p.detail[3] * scale));
      gl.uniform4fv(u.uDetail2, p.detail2);
      gl.uniform1i(u.uMaskCount, src.maskTex ? p.maskCount : 0);
      gl.uniform4fv(u.uMDetail, p.mDetail);
      this.draw(L.fb, L.w, L.h);
      img = L;
    }
    let before = img;
    if (job.before && job.before !== 'none') {
      before = this.target('xB', ww, hh);
      this.develop(src, p, region, before, lod, true);
    }

    // final
    const { p: fprog, u } = this.progs.final;
    gl.useProgram(fprog);
    this.bindTex(0, gl.TEXTURE_2D, img.tex); gl.uniform1i(u.uImg, 0);
    this.bindTex(1, gl.TEXTURE_2D, before.tex); gl.uniform1i(u.uBefore, 1);
    this.bindTex(2, gl.TEXTURE_2D_ARRAY, src.maskTex ?? this.dummyArr); gl.uniform1i(u.uMasks, 2);
    gl.uniform4fv(u.uRegion, region);
    gl.uniformMatrix3fv(u.uOut2Src, false, [M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]]);
    gl.uniform4f(u.uView, v.x, v.y, v.w, v.h);
    gl.uniform2f(u.uTargetSize, T.w, T.h);
    gl.uniform3fv(u.uBg, bg);
    gl.uniform1f(u.uSplit, job.before === 'split' ? job.split ?? 0.5 : -1);
    gl.uniform1i(u.uBeforeAll, job.before === 'all' ? 1 : 0);
    gl.uniform1i(u.uClip, job.clipWarn ? 1 : 0);
    gl.uniform1i(u.uMaskShow, job.maskShow != null && job.maskShow >= 0 && src.maskTex ? job.maskShow : -1);
    gl.uniform3fv(u.uMaskTint, job.maskTint ?? [1, 0.25, 0.3]);
    gl.uniform4f(u.uFx, p.fx[0], p.fx[1], job.outSharpen ?? 0, Math.max(1, (v.w / outPxW) * 1.6));
    gl.uniform2f(u.uOutPx, outPxW, geo.crop.h * fs.h);
    gl.uniform1i(u.uP3, job.p3 ? 1 : 0);
    gl.uniform2f(u.uImgTexel, 1 / ww, 1 / hh);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(clip.x, T.h - clip.y - clip.h, clip.w, clip.h);
    this.draw(T.fb, T.w, T.h);
    gl.disable(gl.SCISSOR_TEST);
  }

  /** An 8-bit offscreen target for thumbnails, histograms and export tiles. */
  offscreen(name: string, w: number, h: number) {
    return this.target('o' + name, w, h, this.gl.RGBA8);
  }

  read(t: { fb: WebGLFramebuffer | null; w: number; h: number }, x = 0, y = 0, w = t.w, h = t.h, out?: Uint8Array) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    const buf = out ?? new Uint8Array(w * h * 4);
    gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  }

  /** Average colour of a small spot of the photo, in sRGB 0..1, edited or original. */
  probe(src: Source, p: Params, suv: [number, number], radiusPx: number, original: boolean): [number, number, number] {
    const gl = this.gl;
    this.setCurves(p); this.setSpots(src, p); this.setLut(p.lut);
    const t = this.target('probe', 4, 4, this.floatOk ? this.floatFmt : gl.RGBA8);
    const rw = (radiusPx * 2) / src.w, rh = (radiusPx * 2) / src.h;
    this.develop(src, p, [suv[0] - rw / 2, suv[1] - rh / 2, rw, rh], t, Math.max(0, Math.log2(radiusPx / 2)), original);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    let r = 0, g = 0, b = 0;
    if (this.floatOk) {
      const f = new Float32Array(64);
      gl.readPixels(0, 0, 4, 4, gl.RGBA, gl.FLOAT, f);
      for (let i = 0; i < 16; i++) { r += f[i * 4]; g += f[i * 4 + 1]; b += f[i * 4 + 2]; }
      return [r / 16, g / 16, b / 16];
    }
    const u8 = new Uint8Array(64);
    gl.readPixels(0, 0, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, u8);
    for (let i = 0; i < 16; i++) { r += u8[i * 4]; g += u8[i * 4 + 1]; b += u8[i * 4 + 2]; }
    return [r / 16 / 255, g / 16 / 255, b / 16 / 255];
  }

  /** Read a downscaled copy of the original (linear → sRGB 8-bit) for analysis tools. */
  analysisPixels(src: Source, p: Params, long = 256, original = true): { w: number; h: number; data: Uint8Array } {
    const sc = long / Math.max(src.w, src.h);
    const w = Math.max(1, Math.round(src.w * sc)), h = Math.max(1, Math.round(src.h * sc));
    const t = this.offscreen('an', w, h);
    this.setCurves(p); this.setSpots(src, p); this.setLut(p.lut);
    this.develop(src, p, [0, 0, 1, 1], t, Math.max(0, Math.log2(1 / sc)), original);
    // work textures store the top of the photo in row 0, so no flip is needed
    return { w, h, data: this.read(t) };
  }

  copyToCanvas2D(t: Tex, ctx: CanvasRenderingContext2D) {
    const data = this.read(t);
    const img = new ImageData(t.w, t.h);
    const row = t.w * 4;
    for (let y = 0; y < t.h; y++) img.data.set(data.subarray((t.h - 1 - y) * row, (t.h - y) * row), y * row);
    ctx.putImageData(img, 0, 0);
  }
}
