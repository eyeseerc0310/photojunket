// History (every change, tap to jump back) and snapshots (named versions).
import { h, icon } from '../../ui/dom';
import { section, promptDialog, menu, tip } from '../../ui/controls';
import type { Ctx } from '../ctx';

export function historyPanel(ctx: Ctx, compareSnapshot: (id: string) => void) {
  const list = h('div', { class: 'hist-list' });
  const snaps = h('div', { class: 'hist-list' });
  const paint = () => {
    const H = ctx.session.hist;
    list.replaceChildren(...H.entries.map((e, i) => {
      const b = h('button', { class: 'hist-item' + (i === H.idx ? ' on' : i > H.idx ? ' future' : '') }, h('span', { class: 'n' }, String(i)), h('span', { class: 'grow' }, e.label),
        h('span', { class: 'caption' }, new Date(e.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })));
      b.addEventListener('click', () => ctx.session.jump(i));
      return b;
    }).reverse());
    const sn = ctx.session.photo.snapshots ?? [];
    snaps.replaceChildren(...(sn.length ? sn.map((s) => {
      const more = h('span', { class: 'icon-btn sm', role: 'button' }, icon('more', 16));
      more.addEventListener('click', (e) => {
        e.stopPropagation();
        menu(more, [
          { label: 'Restore', icon: 'reset', onClick: () => ctx.session.restoreSnapshot(s.id) },
          { label: 'Compare with current', icon: 'compare', onClick: () => compareSnapshot(s.id) },
          { sep: true },
          { label: 'Delete', icon: 'trash', danger: true, onClick: () => ctx.session.deleteSnapshot(s.id) },
        ], 'end');
      });
      const b = h('button', { class: 'hist-item' }, icon('bookmark', 15), h('span', { class: 'grow' }, s.name), h('span', { class: 'caption' }, new Date(s.at).toLocaleDateString()), more);
      b.addEventListener('click', () => ctx.session.restoreSnapshot(s.id));
      return b;
    }) : [h('p', { class: 'tool-hint', style: { padding: '0 16px', margin: '0 0 8px' } }, 'Save a snapshot to keep a version of this edit you can return to or compare.')]));
  };
  const add = tip(h('button', { class: 'btn sm', style: { margin: '0 16px 10px' } }, icon('plus', 14), 'Save snapshot'), 'Keep this version of the edit');
  add.addEventListener('click', async () => {
    const name = await promptDialog('Snapshot name', 'Version ' + ((ctx.session.photo.snapshots?.length ?? 0) + 1));
    if (name) await ctx.session.snapshot(name);
  });
  const off = ctx.session.on('history', paint);
  paint();
  const el = h('div', null,
    section({ id: 'snaps', title: 'Snapshots', body: [h('div', { style: { margin: '0 -16px' } }, snaps, add)] }).el,
    section({ id: 'hist', title: 'History', body: [h('div', { style: { margin: '0 -16px' } }, list)] }).el);
  return { el, cleanup: off };
}
