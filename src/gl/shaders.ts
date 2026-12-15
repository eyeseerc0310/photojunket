// GLSL for the editing pipeline. Everything runs on 16-bit float textures.
//   develop → (mid blur) → local → final (geometry, view, overlays) → screen/export

export const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const COMMON = `
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float encS(float x) { return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(max(x, 0.0), 1.0 / 2.4) - 0.055; }
float decS(float y) { return y <= 0.04045 ? y / 12.92 : pow((y + 0.055) / 1.055, 2.4); }
vec3 encS(vec3 c) { return vec3(encS(c.r), encS(c.g), encS(c.b)); }
vec3 decS(vec3 c) { return vec3(decS(c.r), decS(c.g), decS(c.b)); }
vec3 toOklab(vec3 c) {
  vec3 lms = mat3(0.4122214708, 0.2119034982, 0.0883024619,
                  0.5363325363, 0.6806995451, 0.2817188376,
                  0.0514459929, 0.1073969566, 0.6299787005) * max(c, vec3(0.0));
  lms = pow(lms, vec3(1.0 / 3.0));
  return mat3(0.2104542553, 1.9779984951, 0.0259040371,
              0.7936177850, -2.4285922050, 0.7827717662,
              -0.0040720468, 0.4505937099, -0.8086757660) * lms;
}
vec3 fromOklab(vec3 l) {
  vec3 lms = mat3(1.0, 1.0, 1.0,
                  0.3963377774, -0.1055613458, -0.0894841775,
                  0.2158037573, -0.0638541728, -1.2914855480) * l;
  lms = lms * lms * lms;
  return mat3(4.0767416621, -1.2684380046, -0.0041960863,
              -3.3077115913, 2.6097574011, -0.7034186147,
              0.2309699292, -0.3413193965, 1.7076147010) * lms;
}
float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
`;

// ---------- develop: original → developed colour (sRGB-encoded floats) ----------
export const DEVELOP = `#version 300 es
precision highp float;
precision highp sampler2DArray;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;
${COMMON}
uniform sampler2D uSrc;
uniform vec4 uRegion;      // source uv rect covered by this target
uniform vec2 uSrcSize;     // source pixels
uniform float uLod;
uniform int uBypass;
uniform highp sampler2D uSpots;
uniform int uSpotCount;
uniform vec3 uGain;        // white balance × exposure
uniform vec4 uTone;        // contrast, highlights, shadows, whites (-1..1)
uniform vec4 uTone2;       // blacks, shoulder, base contrast, -
uniform sampler2DArray uMasks;
uniform int uMaskCount;
uniform vec4 uMTone[8];    // exposure (ev), contrast, highlights, shadows
uniform vec4 uMTone2[8];   // whites, blacks, saturation, has curve
uniform vec3 uMWb[8];      // log2 gains
uniform sampler2D uCurves; // rows: 0 global, 1 look, 2.. masks ; rgba = master, r, g, b
uniform float uCurveRows;
uniform vec4 uCurveOn;     // global on, look on, look amount, -
uniform vec4 uHsl[8];      // hue shift (deg), saturation, luminance
uniform int uHslOn;
uniform vec2 uSat;         // vibrance, saturation
uniform vec4 uGrade[4];    // shadows, midtones, highlights, global: oklab a, b, lum, -
uniform vec2 uGradeBlend;  // blending 0..1, balance -1..1
uniform int uLutOn;
uniform sampler3D uLut;
uniform vec2 uLutParam;    // size, amount

const float BAND[8] = float[8](25.0, 58.0, 105.0, 140.0, 195.0, 255.0, 295.0, 340.0);

vec3 src(vec2 uv) { return textureLod(uSrc, uv, uLod).rgb; }

vec3 healed(vec2 suv) {
  vec3 c = src(suv);
  for (int i = 0; i < 256; i++) {
    if (i >= uSpotCount) break;
    vec4 a = texelFetch(uSpots, ivec2(i * 2, 0), 0);     // x, y, radius px, feather
    vec4 b = texelFetch(uSpots, ivec2(i * 2 + 1, 0), 0); // sx, sy, heal(1)/clone(0), ring lod
    vec2 d = (suv - a.xy) * uSrcSize;
    float dist = length(d);
    if (dist >= a.z) continue;
    float w = 1.0 - smoothstep(a.z * (1.0 - a.w), a.z, dist);
    vec2 off = b.xy - a.xy;
    vec3 s = src(suv + off);
    if (b.z > 0.5) {
      // membrane: blend the colour difference measured on a ring around both spots
      vec3 acc = vec3(0.0); float wsum = 0.0;
      for (int k = 0; k < 12; k++) {
        float ang = float(k) * 0.5235988;
        vec2 rp = vec2(cos(ang), sin(ang)) * a.z * 1.05;
        vec2 ruv = a.xy + rp / uSrcSize;
        vec3 dc = textureLod(uSrc, ruv, b.w).rgb - textureLod(uSrc, ruv + off, b.w).rgb;
        float wk = 1.0 / (0.05 * a.z + length(d - rp));
        wk *= wk;
        acc += dc * wk; wsum += wk;
      }
      s += acc / wsum;
    }
    c = mix(c, max(s, vec3(0.0)), w);
  }
  return c;
}

float soft(float y, float knee) {
  return y < knee ? y : knee + (1.0 - knee) * (1.0 - exp(-(y - knee) / (1.0 - knee)));
}

float toneCurve(float y, float con, float hi, float sh, float wh, float bl) {
  float B = -0.08 * bl, W = 1.0 - 0.25 * wh;
  y = (y - B) / (W - B);
  float sm = y * pow(max(1.0 - y / 0.7, 0.0), 2.0);
  y += sh * 1.15 * sm;
  float bump = smoothstep(0.3, 0.85, y);
  if (hi < 0.0) y = mix(y, soft(y, 0.55), -hi * 0.9);
  y += hi * 0.16 * bump * (1.0 - smoothstep(0.95, 1.4, y));
  float k = exp2(con * 1.1);
  float p = 0.46, t = clamp(y, 0.0, 1.0);
  float s = t < p ? p * pow(t / p, k) : 1.0 - (1.0 - p) * pow((1.0 - t) / (1.0 - p), k);
  return s + (y - t);
}

float curveAt(float row, int ch, float x) {
  vec4 v = texture(uCurves, vec2(clamp(x, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, (row + 0.5) / uCurveRows));
  return ch == 0 ? v.r : ch == 1 ? v.g : ch == 2 ? v.b : v.a;
}
vec3 applyCurves(float row, vec3 c) {
  c = vec3(curveAt(row, 0, c.r), curveAt(row, 0, c.g), curveAt(row, 0, c.b));
  return vec3(curveAt(row, 1, c.r), curveAt(row, 2, c.g), curveAt(row, 3, c.b));
}

void main() {
  vec2 suv = uRegion.xy + vUv * uRegion.zw;
  vec3 c = uSpotCount > 0 ? healed(suv) : src(suv);
  if (uBypass == 1) { outColor = vec4(encS(clamp(c, 0.0, 1.0)), 1.0); return; }

  // per-pixel parameters: global + Σ mask weight × mask settings
  vec4 tone = uTone; vec2 tone2 = uTone2.xy; float satAdd = 0.0;
  vec3 gainLog = vec3(0.0);
  float ev = 0.0;
  float mw[8];
  for (int i = 0; i < 8; i++) {
    mw[i] = 0.0;
    if (i >= uMaskCount) continue;
    float m = texture(uMasks, vec3(suv, float(i))).r;
    mw[i] = m;
    if (m <= 0.0) continue;
    ev += m * uMTone[i].x;
    tone.x += m * uMTone[i].y; tone.y += m * uMTone[i].z; tone.z += m * uMTone[i].w;
    tone.w += m * uMTone2[i].x; tone2.x += m * uMTone2[i].y; satAdd += m * uMTone2[i].z;
    gainLog += m * uMWb[i];
  }
  c *= uGain * exp2(gainLog + ev);

  // tone, on perceptual luminance so hues are kept
  float Y = luma(c);
  float y = pow(max(Y, 0.0), 1.0 / 2.2);
  float y2 = toneCurve(y, clamp(tone.x + uTone2.z, -1.5, 1.5), clamp(tone.y, -1.0, 1.0), clamp(tone.z, -1.0, 1.0), clamp(tone.w, -1.0, 1.0), clamp(tone2.x, -1.0, 1.0));
  if (uTone2.y > 0.0) y2 = mix(y2, soft(y2, 0.8), uTone2.y);
  float Y2 = pow(max(y2, 0.0), 2.2);
  const float eps = 1e-4;
  c = c * (Y2 / (Y + eps)) + vec3(Y2) * (eps / (Y + eps));
  // soft gamut: bring channels above white back towards grey
  float mx = max(c.r, max(c.g, c.b));
  if (mx > 1.0) c = mix(c, vec3(min(Y2, 1.0)), clamp((mx - 1.0) / max(mx - Y2, 1e-4), 0.0, 1.0));
  c = clamp(c, 0.0, 1.0);

  // curves (on sRGB-encoded values)
  vec3 p = encS(c);
  if (uCurveOn.x > 0.5) p = applyCurves(0.0, p);
  if (uCurveOn.y > 0.5) p = mix(p, applyCurves(1.0, p), uCurveOn.z);
  for (int i = 0; i < 8; i++) {
    if (i >= uMaskCount) break;
    if (uMTone2[i].w > 0.5 && mw[i] > 0.0) p = mix(p, applyCurves(2.0 + float(i), p), mw[i]);
  }
  c = decS(p);

  // colour in Oklab
  vec3 lab = toOklab(c);
  float C = length(lab.yz);
  float h = degrees(atan(lab.z, lab.y));
  if (h < 0.0) h += 360.0;
  if (uHslOn == 1 && C > 1e-4) {
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float a = BAND[i], b = i == 7 ? BAND[0] + 360.0 : BAND[i + 1];
      float hh = h < a ? h + 360.0 : h;
      if (hh >= a && hh < b) {
        float t = (hh - a) / (b - a); t = t * t * (3.0 - 2.0 * t);
        acc += uHsl[i].xyz * (1.0 - t);
        acc += uHsl[i == 7 ? 0 : i + 1].xyz * t;
      }
    }
    float cw = smoothstep(0.0, 0.06, C);
    h += acc.x * cw;
    C *= max(0.0, 1.0 + acc.y);
    lab.x *= 1.0 + acc.z * 0.3 * cw;
  }
  float vib = uSat.x;
  if (vib != 0.0) {
    float skin = 1.0 - 0.6 * smoothstep(20.0, 45.0, h) * (1.0 - smoothstep(70.0, 95.0, h));
    float amt = vib > 0.0 ? vib * (1.0 - smoothstep(0.0, 0.22, C)) * skin : vib;
    C *= max(0.0, 1.0 + amt);
  }
  C *= max(0.0, 1.0 + uSat.y + satAdd + uTone.x * 0.12);
  lab.yz = C * vec2(cos(radians(h)), sin(radians(h)));

  // colour grading
  float L = clamp(lab.x - uGradeBlend.y * 0.2, 0.0, 1.0);
  float sig = mix(0.14, 0.34, uGradeBlend.x);
  float ws = exp(-L * L / (2.0 * sig * sig));
  float wh = exp(-(1.0 - L) * (1.0 - L) / (2.0 * sig * sig));
  float wm = exp(-(L - 0.55) * (L - 0.55) / (2.0 * sig * sig));
  vec3 g = uGrade[0].xyz * ws + uGrade[1].xyz * wm + uGrade[2].xyz * wh + uGrade[3].xyz;
  lab.yz += g.xy;
  lab.x += g.z;
  c = fromOklab(lab);
  float m2 = max(c.r, max(c.g, c.b));
  float Yc = luma(c);
  if (m2 > 1.0) c = mix(c, vec3(min(Yc, 1.0)), clamp((m2 - 1.0) / max(m2 - Yc, 1e-4), 0.0, 1.0));
  float mn = min(c.r, min(c.g, c.b));
  if (mn < 0.0) c = mix(c, vec3(max(Yc, 0.0)), clamp(-mn / max(Yc - mn, 1e-4), 0.0, 1.0));
  p = encS(clamp(c, 0.0, 1.0));

  if (uLutOn == 1) {
    float n = uLutParam.x;
    vec3 lc = texture(uLut, p * ((n - 1.0) / n) + 0.5 / n).rgb;
    p = mix(p, lc, uLutParam.y);
  }
  outColor = vec4(p, 1.0);
}`;

// ---------- separable gaussian ----------
export const BLUR = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
uniform vec2 uDir;     // texel step × direction
uniform float uSigma;  // in texels
void main() {
  if (uSigma < 0.3) { outColor = texture(uTex, vUv); return; }
  int r = int(ceil(uSigma * 3.0));
  vec4 acc = texture(uTex, vUv);
  float ws = 1.0;
  for (int i = 1; i < 64; i += 2) {
    if (i > r) break;
    float w1 = exp(-float(i * i) / (2.0 * uSigma * uSigma));
    float w2 = exp(-float((i + 1) * (i + 1)) / (2.0 * uSigma * uSigma));
    float w = w1 + w2;
    float o = (float(i) * w1 + float(i + 1) * w2) / w;
    acc += (texture(uTex, vUv + uDir * o) + texture(uTex, vUv - uDir * o)) * w;
    ws += 2.0 * w;
  }
  outColor = acc / ws;
}`;

// ---------- local: clarity, texture, sharpening, noise reduction ----------
export const LOCAL = `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 vUv;
out vec4 outColor;
${COMMON}
uniform sampler2D uDev;   // developed
uniform sampler2D uMid;   // mid blur of developed
uniform sampler2D uLow;   // whole-photo low-res blur (for clarity)
uniform vec4 uRegion;
uniform vec2 uTexel;
uniform vec4 uDetail;     // clarity, texture, sharpen amount, sharpen radius (texels)
uniform vec4 uDetail2;    // sharpen detail, masking, nr luma, nr colour
uniform sampler2DArray uMasks;
uniform int uMaskCount;
uniform vec4 uMDetail[8]; // clarity, texture, sharpness, noise
void main() {
  vec2 suv = uRegion.xy + vUv * uRegion.zw;
  vec3 p = texture(uDev, vUv).rgb;
  vec3 pm = texture(uMid, vUv).rgb;
  vec3 pl = texture(uLow, suv).rgb;
  vec4 d = uDetail; float nr = uDetail2.z;
  for (int i = 0; i < 8; i++) {
    if (i >= uMaskCount) break;
    float m = texture(uMasks, vec3(suv, float(i))).r;
    d.x += m * uMDetail[i].x; d.y += m * uMDetail[i].y; d.z += m * uMDetail[i].z; nr += m * uMDetail[i].w;
  }
  float Y = luma(p), Ym = luma(pm), Yl = luma(pl);

  // noise reduction: edge-aware pull towards the local average
  if (nr > 0.0) {
    float sig = 0.015 + nr * 0.06;
    float w = clamp(nr, 0.0, 1.0) * exp(-(Y - Ym) * (Y - Ym) / (2.0 * sig * sig));
    p = mix(p, pm, w);
    Y = luma(p);
  }
  if (uDetail2.w > 0.0) {
    vec3 chroma = pm - vec3(Ym);
    p = mix(p, vec3(Y) + chroma, clamp(uDetail2.w, 0.0, 1.0));
  }
  // clarity: local contrast in the mid-tones
  float mid = 1.0 - pow(abs(2.0 * Y - 1.0), 2.0);
  float dy = d.x * (Y - Yl) * 0.9 * mid;
  // texture: mid-frequency detail
  dy += d.y * (Y - Ym) * 1.4;
  // sharpening: unsharp mask with a small blur
  if (d.z != 0.0) {
    vec2 o = uTexel * d.w;
    vec3 b = (texture(uDev, vUv + vec2(o.x, 0.0)).rgb + texture(uDev, vUv - vec2(o.x, 0.0)).rgb +
              texture(uDev, vUv + vec2(0.0, o.y)).rgb + texture(uDev, vUv - vec2(0.0, o.y)).rgb) * 0.25;
    float detail = Y - luma(mix(b, texture(uDev, vUv).rgb, 0.2));
    float thr = (1.0 - uDetail2.x) * 0.02;
    detail = sign(detail) * max(abs(detail) - thr, 0.0);
    float edge = abs(Y - Ym);
    float mk = uDetail2.y > 0.0 ? smoothstep(uDetail2.y * 0.03, uDetail2.y * 0.03 + 0.02, edge) : 1.0;
    dy += d.z * detail * 2.5 * mk;
  }
  p += dy;
  outColor = vec4(p, 1.0);
}`;

// ---------- final: geometry + view + overlays ----------
export const FINAL = `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 vUv;
out vec4 outColor;
${COMMON}
uniform sampler2D uImg;     // processed, in source space over uRegion
uniform sampler2D uBefore;  // unedited, same region
uniform vec4 uRegion;
uniform mat3 uOut2Src;      // output uv → source uv
uniform vec4 uView;         // target px of output (0,0) and size: x, y, w, h
uniform vec2 uTargetSize;
uniform vec3 uBg;
uniform float uSplit;       // <0 off; else output-x where "before" ends
uniform int uBeforeAll;
uniform int uClip;
uniform int uMaskShow;
uniform sampler2DArray uMasks;
uniform vec3 uMaskTint;
uniform vec4 uFx;           // vignette, grain, output sharpen, grain size
uniform vec2 uOutPx;        // output size in pixels (for grain / vignette)
uniform int uP3;
uniform vec2 uImgTexel;

vec3 fetch(sampler2D t, vec2 suv) { return texture(t, (suv - uRegion.xy) / uRegion.zw).rgb; }
void main() {
  vec2 frag = gl_FragCoord.xy;
  frag.y = uTargetSize.y - frag.y;
  vec2 ouv = (frag - uView.xy) / uView.zw;
  if (ouv.x < 0.0 || ouv.y < 0.0 || ouv.x > 1.0 || ouv.y > 1.0) { outColor = vec4(uBg, 1.0); return; }
  vec3 s = uOut2Src * vec3(ouv, 1.0);
  vec2 suv = s.xy / s.z;
  if (suv.x < 0.0 || suv.y < 0.0 || suv.x > 1.0 || suv.y > 1.0) { outColor = vec4(uBg, 1.0); return; }
  bool before = uBeforeAll == 1 || (uSplit >= 0.0 && ouv.x < uSplit);
  vec3 p = before ? fetch(uBefore, suv) : fetch(uImg, suv);
  if (!before) {
    if (uFx.z > 0.0) {
      vec2 l = (suv - uRegion.xy) / uRegion.zw;
      vec3 b = (texture(uImg, l + vec2(uImgTexel.x, 0.0)).rgb + texture(uImg, l - vec2(uImgTexel.x, 0.0)).rgb +
                texture(uImg, l + vec2(0.0, uImgTexel.y)).rgb + texture(uImg, l - vec2(0.0, uImgTexel.y)).rgb) * 0.25;
      p += (p - b) * uFx.z;
    }
    if (uFx.x != 0.0) {
      vec2 q = (ouv - 0.5) * vec2(uOutPx.x / max(uOutPx.x, uOutPx.y), uOutPx.y / max(uOutPx.x, uOutPx.y)) * 2.0;
      float r = dot(q, q);
      float v = smoothstep(0.25, 1.6, r);
      vec3 lin = decS(clamp(p, 0.0, 1.0));
      lin *= uFx.x < 0.0 ? 1.0 + uFx.x * v * 0.85 : 1.0;
      p = encS(lin);
      if (uFx.x > 0.0) p = mix(p, vec3(1.0), uFx.x * v * 0.6);
    }
    if (uFx.y > 0.0) {
      vec2 gp = floor(ouv * uOutPx / uFx.w);
      float n = hash(gp) + hash(gp + 17.3) - 1.0;
      float Y = luma(p);
      p += n * uFx.y * 0.12 * (1.0 - abs(2.0 * Y - 1.0) * 0.6);
    }
  }
  p = clamp(p, 0.0, 1.0);
  if (uClip == 1) {
    if (max(p.r, max(p.g, p.b)) >= 0.996) p = vec3(1.0, 0.15, 0.2);
    else if (max(p.r, max(p.g, p.b)) <= 0.004) p = vec3(0.15, 0.4, 1.0);
  }
  if (uMaskShow >= 0) {
    float m = texture(uMasks, vec3(suv, float(uMaskShow))).r;
    p = mix(p, uMaskTint, m * 0.55);
  }
  if (uP3 == 1) {
    vec3 lin = decS(p);
    lin = mat3(0.8225, 0.0332, 0.0171, 0.1774, 0.9669, 0.0724, 0.0000, 0.0000, 0.9108) * lin;
    p = encS(lin);
  }
  p += (hash(frag + fract(uView.xy)) - 0.5) / 255.0;
  outColor = vec4(p, 1.0);
}`;

export const COPY = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
void main() { outColor = texture(uTex, vUv); }`;
