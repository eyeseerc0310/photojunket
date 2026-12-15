// Batch work: copy/paste edit settings (choosing which parts), apply a look or
// preset to many photos, rate/flag/delete a selection.
import { h, icon } from '../ui/dom';
import { dialog, menu, toast, confirmDialog, type MenuItem } from '../ui/controls';
import { store } from '../state';
import { db, uid } from '../db/db';
import { GROUPS, applyGroups, normalize, isEdited, clone, groupEdited, type Settings, type Group, type LookRef } from '../edit/settings';
import { LOOKS } from '../looks/looks';
import type { Session } from '../edit/session';
import type { Renderer } from '../gl/renderer';
import { queueThumbs } from './editor';

interface Clip { settings: Settings; groups: Group[]; from: string }
const CLIP_KEY = 'pj.clipboard';
let clip: Clip | null = (() => { try { const c = JSON.parse(localStorage.getItem(CLIP_KEY) || 'null'); return c ? { ...c, settings: normalize(c.settings) } : null; } catch { return null; } })();
export const hasClipboard = () => !!clip;

/** Everything except crop and masks (and spot healing), which rarely suit another photo. */
const DEFAULT_GROUPS: Group[] = ['light', 'wb', 'colour', 'hsl', 'curves', 'grading', 'detail', 'look'];

function groupChooser(s: Settings | null, initial: Group[]) {
  const chosen = new Set(initial);
  const rows = GROUPS.map((g) => {
    const cb = h('input', { type: 'checkbox', checked: chosen.has(g.id) }) as HTMLInputElement;
    cb.addEventListener('change', () => { if (cb.checked) chosen.add(g.id); else chosen.delete(g.id); });
    const edited = s ? groupEdited(s, g.id) : true;
    return { g, cb, el: h('label', { class: 'check-row' }, cb, h('span', { class: 'grow' }, g.label), s && !edited ? h('span', { class: 'caption' }, 'not changed') : null) };
  });
  const all = h('button', { class: 'btn plain sm', onclick: () => rows.forEach((r) => { r.cb.checked = true; chosen.add(r.g.id); }) }, 'All');
  const none = h('button', { class: 'btn plain sm', onclick: () => rows.forEach((r) => { r.cb.checked = false; chosen.delete(r.g.id); }) }, 'None');
  const el = h('div', { class: 'col', style: { gap: '6px' } }, h('div', { class: 'row', style: { justifyContent: 'flex-end', gap: '4px' } }, all, none), h('div', { class: 'check-list' }, ...rows.map((r) => r.el)));
  return { el, get: () => GROUPS.map((g) => g.id).filter((g) => chosen.has(g)) };
}

/** Copy settings from a photo: choose which parts. */
export function copySettings(s: Settings, fromId: string) {
  const ch = groupChooser(s, clip?.groups ?? DEFAULT_GROUPS);
  const ok = h('button', { class: 'btn primary' }, icon('copy', 15), 'Copy');
  const d = dialog({ title: 'Copy settings', body: [h('p', { class: 'muted', style: { margin: '0 0 8px' } }, 'Choose what to copy. Crop and masks are usually left out.'), ch.el], foot: [ok] });
  ok.addEventListener('click', () => {
    const groups = ch.get();
    if (!groups.length) return;
    clip = { settings: clone(s), groups, from: fromId };
    localStorage.setItem(CLIP_KEY, JSON.stringify(clip));
    d.close();
    toast(`Copied ${groups.length === GROUPS.length ? 'all settings' : groups.length + ' setting group' + (groups.length === 1 ? '' : 's')}`);
  });
}

/** AI masks point at stored images; give each pasted copy its own. */
async function ownMasks(s: Settings) {
  for (const m of s.masks) for (const c of m.components) if (c.type === 'ai') {
    const b = await db.get<Blob>('blobs', c.blob);
    const id = 'ai:' + uid();
    if (b) await db.put('blobs', b, id);
    c.blob = id;
  }
}

/** Apply settings to many photos; the open photo goes through its session (so it joins the history). */
async function applyTo(ids: string[], f: (s: Settings) => Settings | Promise<Settings>, label: string, r: Renderer, current: Session | null) {
  const others: string[] = [];
  for (const id of ids) {
    if (current && current.photo.id === id) { current.commit(await f(clone(current.s)), label); continue; }
    const p = store.photos.get(id);
    if (!p) continue;
    const s2 = await f(normalize(p.edit));
    await store.update(id, { edit: isEdited(s2) ? s2 : null, edited: isEdited(s2) });
    others.push(id);
  }
  if (others.length) queueThumbs(others, r);
}

export async function pasteSettings(ids: string[], r: Renderer, current: Session | null, choose = false) {
  if (!clip) { toast('Copy settings from a photo first.'); return; }
  const c = clip;
  const run = async (groups: Group[]) => {
    await applyTo(ids, async (s) => { const n = applyGroups(s, c.settings, groups); if (groups.includes('masks')) await ownMasks(n); return n; }, 'Paste settings', r, current);
    toast(`Pasted onto ${ids.length} photo${ids.length === 1 ? '' : 's'}`);
  };
  if (!choose) { await run(c.groups); return; }
  const ch = groupChooser(c.settings, c.groups);
  const ok = h('button', { class: 'btn primary' }, icon('paste', 15), `Paste to ${ids.length}`);
  const d = dialog({ title: 'Paste settings', body: ch.el, foot: [ok] });
  ok.addEventListener('click', () => { const g = ch.get(); if (!g.length) return; d.close(); run(g); });
}

export function lookMenu(anchor: Element, ids: string[], r: Renderer, current: Session | null) {
  const apply = (look: LookRef | null, name: string) => {
    applyTo(ids, (s) => { s.look = look; return s; }, look ? 'Look: ' + name : 'Remove look', r, current);
    toast(look ? `${name} applied to ${ids.length} photo${ids.length === 1 ? '' : 's'}` : 'Look removed');
  };
  const items: MenuItem[] = [{ heading: 'Looks' }, ...LOOKS.map((l) => ({ label: l.name, onClick: () => apply({ kind: 'builtin', id: l.id, name: l.name, amount: 100 }, l.name) }))];
  if (store.presets.length) items.push({ sep: true }, { heading: 'My presets' }, ...store.presets.map((p) => ({ label: p.name, onClick: () => apply({ kind: 'preset', id: p.id, name: p.name, amount: 100 }, p.name) })));
  if (store.luts.length) items.push({ sep: true }, { heading: 'LUTs' }, ...store.luts.map((l) => ({ label: l.name, onClick: () => apply({ kind: 'lut', id: l.id, name: l.name, amount: 100 }, l.name) })));
  items.push({ sep: true }, { label: 'Remove look', icon: 'x', onClick: () => apply(null, '') });
  menu(anchor, items);
}

export async function resetEdits(ids: string[], r: Renderer, current: Session | null) {
  if (!(await confirmDialog('Revert to original?', `All edits on ${ids.length} photo${ids.length === 1 ? '' : 's'} will be cleared. Snapshots are kept, and you can undo on the open photo.`, 'Revert'))) return;
  await applyTo(ids, () => normalize(null), 'Revert to original', r, current);
}

export async function deletePhotos(ids: string[]) {
  if (!ids.length) return false;
  const ok = await confirmDialog(ids.length === 1 ? 'Delete this photo?' : `Delete ${ids.length} photos?`, 'They will be removed from this device, with their edits. This can’t be undone.', 'Delete', true);
  if (!ok) return false;
  await store.remove(ids);
  toast(`Deleted ${ids.length} photo${ids.length === 1 ? '' : 's'}`);
  return true;
}

export function rate(ids: string[], v: number) { for (const id of ids) store.update(id, { rating: v }); }
export function flag(ids: string[], f: 0 | 1 | -1) {
  // toggle off when every target already has that flag
  const all = ids.every((id) => store.photos.get(id)?.flag === f);
  for (const id of ids) store.update(id, { flag: all ? 0 : f });
}
