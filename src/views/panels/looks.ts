// Looks: built-in looks with live previews, your presets, imported LUTs and
// Match look. Each look has an Amount slider.
import { h, icon } from '../../ui/dom';
import { section, slider, tip, toast, menu, dialog, promptDialog, confirmDialog } from '../../ui/controls';
import { LOOKS, parseCube } from '../../looks/looks';
import { type LookRef, GROUPS, type Group, pickGroup, applyGroups, normalize, clone, groupEdited } from '../../edit/settings';
import type { Ctx } from '../ctx';
import { prepare } from '../../gl/params';
import { resolveLook } from '../../edit/session';
import { renderSmall, toCanvas } from '../thumbs';
import { store } from '../../state';
import { db, uid, type Preset, type LutRec } from '../../db/db';
import { pickPhoto } from '../picker';
import { statsOf, pixelsOfBlob, matchSettings } from '../../tools/auto';

export function looksPanel(ctx: Ctx) {
  const S = () => ctx.session.s;
  const amount = slider({
    label: 'Amount', min: 0, max: 100, step: 1, value: S().look?.amount ?? 100, def: 100, fmt: (v) => Math.round(v) + '%',
    help: 'How strongly the look is applied.',
    onInput: (v) => { if (S().look) ctx.session.preview({ ...S(), look: { ...S().look!, amount: v } }); },
    onCommit: (v) => { if (S().look) ctx.session.commit({ ...S(), look: { ...S().look!, amount: v } }, `${S().look!.name} ${Math.round(v)}%`); },
  });
  const amountRow = h('div', null, amount.el);
  const current = h('div', { class: 'row' });
  const paintCurrent = () => {
    const L = S().look;
    amountRow.classList.toggle('hidden', !L);
    if (L) amount.set(L.amount);
    current.replaceChildren(
      h('span', { class: 'grow', style: { fontWeight: '600' } }, L ? L.name : 'No look'),
      ...(L ? [h('button', { class: 'btn plain sm', onclick: () => ctx.session.commit({ ...S(), look: null }, 'Remove look') }, 'Remove')] : []));
  };

  const strip = (items: { ref: Omit<LookRef, 'amount'>; label: string }[]) => {
    const box = h('div', { class: 'looks-strip' });
    const none = { ref: null as any, label: 'Original' };
    for (const it of [none, ...items]) {
      const canvas = h('canvas', { width: 168, height: 168 });
      const b = h('button', { class: 'look', 'data-id': it.ref?.id ?? '' }, h('div', { class: 'lk-img' }, canvas), h('span', null, it.label));
      const ref = it.ref ? { ...it.ref, amount: 100 } as LookRef : null;
      const draw = () => {
        const src = ctx.session.source;
        if (!src) return;
        const s = { ...S(), look: ref };
        const p = prepare(s, ctx.session.info(), resolveLook(s));
        toCanvas(renderSmall(ctx.renderer, src, p, S().geometry, 168, 168), canvas);
      };
      thumbs.push({ draw, b, id: it.ref?.id ?? '' });
      // hover (or long-press) previews the look on the photo
      let held: any = null, previewing = false;
      const startPreview = () => { previewing = true; ctx.session.preview({ ...S(), look: ref ? { ...ref, amount: S().look?.id === ref.id ? S().look!.amount : 100 } : null }); };
      const stopPreview = () => { if (previewing) { previewing = false; ctx.session.preview(ctx.session.hist.entries[ctx.session.hist.idx].s); } };
      b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') startPreview(); });
      b.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') stopPreview(); clearTimeout(held); });
      b.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') held = setTimeout(startPreview, 350); });
      b.addEventListener('pointerup', () => clearTimeout(held));
      b.addEventListener('click', () => {
        if (previewing && !matchMedia('(pointer: fine)').matches) { stopPreview(); return; }
        previewing = false;
        const base = ctx.session.hist.entries[ctx.session.hist.idx].s;
        ctx.session.commit({ ...base, look: ref }, ref ? 'Look: ' + ref.name : 'Remove look');
      });
      box.appendChild(b);
    }
    return box;
  };

  let thumbs: { draw: () => void; b: HTMLElement; id: string }[] = [];
  const builtin = strip(LOOKS.map((l) => ({ ref: { kind: 'builtin' as const, id: l.id, name: l.name }, label: l.name })));

  // your presets & LUTs
  const userBox = h('div');
  const paintUser = () => {
    const kids: HTMLElement[] = [];
    const groups = new Map<string, Preset[]>();
    for (const p of store.presets) { if (!groups.has(p.group)) groups.set(p.group, []); groups.get(p.group)!.push(p); }
    for (const [g, list] of groups) {
      kids.push(h('div', { class: 'label-sm sub-head' }, g || 'My presets'));
      kids.push(h('div', { class: 'chips' }, ...list.map((p) => {
        const c = h('button', { class: 'chip' }, p.name);
        c.addEventListener('click', () => ctx.session.commit(applyGroups(S(), normalize(p.settings), p.groups as Group[]), 'Preset: ' + p.name));
        c.addEventListener('contextmenu', (e) => { e.preventDefault(); presetMenu(c, p); });
        let t: any; c.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') t = setTimeout(() => presetMenu(c, p), 500); });
        c.addEventListener('pointerup', () => clearTimeout(t));
        return c;
      })));
    }
    if (store.luts.length) {
      kids.push(h('div', { class: 'label-sm sub-head' }, 'LUTs'));
      kids.push(strip(store.luts.map((l) => ({ ref: { kind: 'lut' as const, id: l.id, name: l.name }, label: l.name }))));
    }
    if (!kids.length) kids.push(h('p', { class: 'tool-hint', style: { margin: '0 0 4px' } }, 'Save any edit as a preset, or import a .cube LUT to use it as a look.'));
    userBox.replaceChildren(...kids);
    requestAnimationFrame(drawAll);
  };
  const presetMenu = (anchor: HTMLElement, p: Preset) => menu(anchor, [
    { label: 'Rename…', icon: 'ruler', onClick: async () => { const n = await promptDialog('Rename preset', p.name); if (n) { p.name = n; await db.put('presets', p); store.emit('presets'); } } },
    { label: 'Move to group…', icon: 'folder', onClick: async () => { const n = await promptDialog('Group', p.group || 'My presets', 'Move'); if (n) { p.group = n; await db.put('presets', p); store.emit('presets'); } } },
    { sep: true },
    { label: 'Delete', icon: 'trash', danger: true, onClick: async () => { if (await confirmDialog('Delete preset?', `“${p.name}” will be removed.`, 'Delete', true)) { await db.del('presets', p.id); store.presets = store.presets.filter((x) => x !== p); store.emit('presets'); } } },
  ]);
  const offPresets = store.on('presets', paintUser);

  const savePreset = () => {
    const chosen = new Set<Group>(GROUPS.filter((g) => g.id !== 'geometry' && g.id !== 'masks' && g.id !== 'heal' && groupEdited(S(), g.id)).map((g) => g.id));
    const name = h('input', { class: 'text-input', type: 'text', placeholder: 'Preset name' }) as HTMLInputElement;
    const group = h('input', { class: 'text-input', type: 'text', value: 'My presets', list: 'pj-groups' }) as HTMLInputElement;
    const dl = h('datalist', { id: 'pj-groups' }, ...[...new Set(store.presets.map((p) => p.group))].map((g) => h('option', { value: g })));
    const list = h('div', { class: 'list' }, ...GROUPS.map((g) => {
      const cb = h('input', { type: 'checkbox', checked: chosen.has(g.id) }) as HTMLInputElement;
      cb.addEventListener('change', () => { if (cb.checked) chosen.add(g.id); else chosen.delete(g.id); });
      return h('label', null, h('span', { class: 'grow' }, g.label), groupEdited(S(), g.id) ? h('span', { class: 'caption' }, 'edited') : null, cb);
    }));
    const save = h('button', { class: 'btn primary' }, 'Save preset');
    const d = dialog({ title: 'New preset', body: [h('div', { class: 'col' }, name, group, dl), h('div', { class: 'label-sm', style: { margin: '16px 0 6px' } }, 'Include'), list], foot: [save] });
    setTimeout(() => name.focus(), 50);
    name.addEventListener('keydown', (e) => e.stopPropagation());
    group.addEventListener('keydown', (e) => e.stopPropagation());
    save.addEventListener('click', async () => {
      const groups = [...chosen];
      if (!groups.length) { toast('Choose at least one group of settings.'); return; }
      const settings: any = {};
      const full = clone(S());
      for (const g of groups) {
        if (g === 'wb' || g === 'colour') settings.colour = full.colour;
        else (settings as any)[g === 'curves' ? 'curves' : g] = pickGroup(full, g);
      }
      const p: Preset = { id: uid(), name: name.value.trim() || 'Preset ' + (store.presets.length + 1), group: group.value.trim() || 'My presets', settings, groups, at: Date.now() };
      await db.put('presets', p);
      store.presets.push(p);
      store.emit('presets');
      d.close();
      toast('Preset saved');
    });
  };

  const importLut = () => {
    const input = h('input', { type: 'file', accept: '.cube', multiple: true }) as HTMLInputElement;
    input.addEventListener('change', async () => {
      for (const f of Array.from(input.files ?? [])) {
        try {
          const lut = parseCube(await f.text(), f.name);
          const rec: LutRec = { id: uid(), name: f.name.replace(/\.cube$/i, ''), size: lut.size, data: lut.data, at: Date.now() };
          await db.put('luts', rec);
          store.luts.push(rec);
          toast(`Imported ${rec.name}`);
        } catch (e: any) { toast(`${f.name}: ${e.message}`); }
      }
      paintUser();
    });
    input.click();
  };

  const matchBtn = tip(h('button', { class: 'btn sm' }, icon('copyPlus', 15), 'Match a photo…'), 'Give this photo the colour and tone feel of another one');
  matchBtn.addEventListener('click', async () => {
    const id = await pickPhoto('Match the look of…', ctx.session.photo.id);
    if (!id || !ctx.session.source) return;
    const blob = await db.get<Blob>('thumbs', id);
    if (!blob) return;
    const ref = statsOf(await pixelsOfBlob(blob));
    const px = ctx.renderer.analysisPixels(ctx.session.source, ctx.session.params({ ...S(), look: null }), 192, false);
    const cur = statsOf(px.data);
    const data = matchSettings(cur, ref);
    const name = 'Match: ' + (store.photos.get(id)?.name ?? 'photo');
    ctx.session.commit({ ...S(), look: { kind: 'match', id: 'match-' + id, name, amount: 100, data } }, name);
  });

  const drawAll = () => { for (const t of thumbs) if (t.b.isConnected) t.draw(); paintOn(); };
  const paintOn = () => thumbs.forEach((t) => t.b.classList.toggle('on', (S().look?.id ?? '') === t.id));

  const el = h('div', null,
    h('div', { class: 'insp-top' }, current, amountRow),
    section({ id: 'looks-builtin', title: 'Looks', body: [builtin] }).el,
    section({
      id: 'looks-user', title: 'Presets & LUTs', body: [
        userBox,
        h('div', { class: 'row', style: { marginTop: '8px', flexWrap: 'wrap' } },
          h('button', { class: 'btn sm', onclick: savePreset }, icon('plus', 15), 'Save preset'),
          h('button', { class: 'btn sm', onclick: importLut }, icon('upload', 15), 'Import LUT')),
      ],
    }).el,
    section({ id: 'looks-match', title: 'Match look', body: [h('p', { class: 'tool-hint', style: { margin: '0 0 8px' } }, 'Pick a reference photo; its tones and colours are applied as a look you can dial in with Amount.'), h('div', { class: 'row' }, matchBtn)] }).el,
  );
  paintUser();
  ctx.binds.push(paintCurrent, paintOn);
  paintCurrent();
  requestAnimationFrame(drawAll);
  let t: any;
  return {
    el,
    /** Previews follow the edit, a moment after it settles. */
    onEdit: () => { clearTimeout(t); t = setTimeout(drawAll, 300); },
    cleanup: () => { offPresets(); },
  };
}
