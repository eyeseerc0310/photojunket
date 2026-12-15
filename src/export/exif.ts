// A tiny EXIF writer: camera, lens and exposure details for exported JPEGs.
import type { Exif } from '../db/db';

type Entry = { tag: number; type: number; count: number; value: Uint8Array };

const ascii = (s: string) => { const b = new TextEncoder().encode(s + '\0'); return b; };
const u16 = (v: number) => new Uint8Array([(v >> 8) & 255, v & 255]);
const u32 = (v: number) => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
function rational(v: number) {
  let den = 1;
  while (Math.abs(v * den - Math.round(v * den)) > 1e-6 && den < 1e6) den *= 10;
  if (v < 1 && v > 0) { const d = Math.round(1 / v); if (Math.abs(1 / d - v) < 1e-6) return new Uint8Array([...u32(1), ...u32(d)]); }
  return new Uint8Array([...u32(Math.round(v * den)), ...u32(den)]);
}
const fmtDate = (t: number) => {
  const d = new Date(t), p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}:${p(d.getMonth() + 1)}:${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

function ifd(entries: Entry[], offset: number, next = 0): Uint8Array {
  entries.sort((a, b) => a.tag - b.tag);
  const head = 2 + entries.length * 12 + 4;
  const parts: number[] = [...u16(entries.length)];
  const data: number[] = [];
  for (const e of entries) {
    parts.push(...u16(e.tag), ...u16(e.type), ...u32(e.count));
    if (e.value.length <= 4) { const v = [...e.value]; while (v.length < 4) v.push(0); parts.push(...v); }
    else {
      parts.push(...u32(offset + head + data.length));
      data.push(...e.value);
      if (data.length % 2) data.push(0);
    }
  }
  parts.push(...u32(next));
  return new Uint8Array([...parts, ...data]);
}

export function buildExif(x: Exif): Uint8Array {
  const ifd0: Entry[] = [];
  const add = (list: Entry[], tag: number, type: number, value: Uint8Array, count?: number) => list.push({ tag, type, count: count ?? value.length, value });
  if (x.make) add(ifd0, 0x010f, 2, ascii(x.make));
  if (x.model) add(ifd0, 0x0110, 2, ascii(x.model));
  add(ifd0, 0x0112, 3, u16(1), 1);
  add(ifd0, 0x0131, 2, ascii('Photojunket'));
  const exif: Entry[] = [];
  if (x.shutter) add(exif, 0x829a, 5, rational(x.shutter), 1);
  if (x.aperture) add(exif, 0x829d, 5, rational(x.aperture), 1);
  if (x.iso) add(exif, 0x8827, 3, u16(Math.min(65535, x.iso)), 1);
  if (x.taken) add(exif, 0x9003, 2, ascii(fmtDate(x.taken)));
  if (x.focal) add(exif, 0x920a, 5, rational(x.focal), 1);
  if (x.focal35) add(exif, 0xa405, 3, u16(Math.round(x.focal35)), 1);
  if (x.lens) add(exif, 0xa434, 2, ascii(x.lens));
  // IFD0 layout first to learn where the Exif IFD will sit
  const ptr: Entry = { tag: 0x8769, type: 4, count: 1, value: u32(0) };
  const ifd0Entries = [...ifd0, ptr];
  const first = ifd(ifd0Entries.map((e) => ({ ...e })), 8);
  const exifOffset = 8 + first.length;
  ptr.value = u32(exifOffset);
  const ifd0Bytes = ifd(ifd0Entries, 8);
  const exifBytes = ifd(exif, exifOffset);
  const tiff = new Uint8Array([0x4d, 0x4d, 0, 42, ...u32(8), ...ifd0Bytes, ...exifBytes]);
  return tiff;
}

/** Put an APP1 EXIF segment right after the JPEG's start marker. */
export function insertExif(jpeg: Uint8Array, tiff: Uint8Array): Blob {
  const header = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0]);
  const len = 2 + header.length + tiff.length;
  const seg = new Uint8Array([0xff, 0xe1, (len >> 8) & 255, len & 255, ...header, ...tiff]);
  return new Blob([jpeg.subarray(0, 2) as any, seg as any, jpeg.subarray(2) as any], { type: 'image/jpeg' });
}
