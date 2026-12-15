// Culling: one photo full screen; swipe or arrow keys to move, 1–5 to rate,
// P to pick, X to reject, U to unflag.
import { h, icon } from '../ui/dom';
import { store } from '../state';
import { stars } from './library';
import { db, originals } from '../db/db';

export function openCull(startId?: string, onEdit?: (id: string) => void) {
  const list = store.ordered();
  if (!list.length) return;
  let i = Math.max(0, list.findIndex((p) => p.id === (startId ?? store.current)));
  const img = h('img', { alt: '' }) as HTMLImageElement;
  const big = new Map<string, string>();
  const imgBox = h('div', { class: 'c-img' }, img);
  const count = h('span', { class: 'c-count' });
  const name = h('span', { class: 'grow', style: { fontWeight: '600', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } });
  const bottom = h('div', { class: 'c-bottom' });
  const close = () => { el.remove(); removeEventListener('keydown', key, true); big.forEach((u) => URL.revokeObjectURL(u)); store.setCurrent(list[i]?.id ?? null); };
  const el = h('div', { class: 'cull', role: 'dialog', 'aria-label': 'Culling' },
    h('div', { class: 'c-top' }, h('button', { class: 'icon-btn', onclick: close, 'aria-label': 'Close' }, icon('x', 20)), name, count,
      onEdit ? h('button', { class: 'btn sm', style: { background: 'rgba(255,255,255,.14)', color: '#fff' }, onclick: () => { const id = list[i].id; close(); onEdit(id); } }, icon('sliders', 15), 'Edit') : null),
    imgBox, bottom);
  document.body.appendChild(el);

  const loadBig = async (id: string) => {
    if (big.has(id)) return big.get(id)!;
    const p = store.photos.get(id)!;
    // edited photos and RAW files show their rendered thumbnail; others show the original
    let blob: Blob | null = null;
    if (!p.edited && (p.kind === 'jpeg' || p.kind === 'png' || p.kind === 'webp')) blob = await originals.get(id);
    if (!blob) blob = (await db.get<Blob>('thumbs', id)) ?? null;
    const u = blob ? URL.createObjectURL(blob) : '';
    big.set(id, u);
    return u;
  };
  const show = async (dir = 0) => {
    const p = list[i];
    if (!p) return;
    name.textContent = p.name;
    count.textContent = `${i + 1} / ${list.length}`;
    const thumb = await store.thumbUrl(p.id);
    if (thumb) img.src = thumb;
    if (dir) { img.style.transform = `translateX(${dir * 30}px)`; img.style.opacity = '0.4'; requestAnimationFrame(() => { img.style.transform = ''; img.style.opacity = ''; }); }
    loadBig(p.id).then((u) => { if (list[i] === p && u) img.src = u; });
    if (list[i + 1]) loadBig(list[i + 1].id);
    paintBottom();
  };
  const paintBottom = () => {
    const p = list[i];
    const flag = (f: 0 | 1 | -1, label: string, ic: string, cls: string) => h('button', { class: 'flag-btn ' + (p.flag === f ? cls : ''), onclick: () => setFlag(p.flag === f ? 0 : f) }, icon(ic, 16), label);
    bottom.replaceChildren(
      stars(p.rating, (r) => setRating(r), 26),
      flag(1, 'Pick', 'flag', 'pick'), flag(-1, 'Reject', 'x', 'reject'));
  };
  const setRating = (r: number) => { store.update(list[i].id, { rating: r }); paintBottom(); };
  const setFlag = (f: 0 | 1 | -1) => { store.update(list[i].id, { flag: f }); paintBottom(); };
  const go = (d: number) => { const n = i + d; if (n < 0 || n >= list.length) return; i = n; show(d); };
  const key = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey) return;
    let used = true;
    if (e.key === 'ArrowRight' || e.key === ' ') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
    else if (/^[0-5]$/.test(e.key)) setRating(+e.key);
    else if (e.key === 'p' || e.key === 'P') { setFlag(1); if (e.shiftKey) go(1); }
    else if (e.key === 'x' || e.key === 'X') { setFlag(-1); if (e.shiftKey) go(1); }
    else if (e.key === 'u' || e.key === 'U') setFlag(0);
    else if (e.key === 'Escape') close();
    else used = false;
    if (used) { e.preventDefault(); e.stopPropagation(); }
  };
  addEventListener('keydown', key, true);
  // swipe
  let sx = 0, sy = 0, st = 0;
  imgBox.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; st = performance.now(); });
  imgBox.addEventListener('pointerup', (e) => {
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4 && performance.now() - st < 700) go(dx < 0 ? 1 : -1);
    else if (dy > 120 && Math.abs(dy) > Math.abs(dx) * 1.5) close();
  });
  show();
}
