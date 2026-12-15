// A sheet to pick one photo from the library.
import { h } from '../ui/dom';
import { dialog } from '../ui/controls';
import { store } from '../state';

export function pickPhoto(title: string, exclude?: string): Promise<string | null> {
  return new Promise((res) => {
    let done = false;
    const grid = h('div', { class: 'grid', style: { '--tile': '110px' } as any });
    const d = dialog({ title, body: grid, wide: true, onClose: () => { if (!done) res(null); } });
    for (const p of store.ordered()) {
      if (p.id === exclude) continue;
      const img = h('img', { alt: p.name, loading: 'lazy' }) as HTMLImageElement;
      img.onload = () => img.classList.add('loaded');
      store.thumbUrl(p.id).then((u) => { if (u) img.src = u; });
      const t = h('button', { class: 'tile', style: { border: '0', padding: '0' }, title: p.name }, img);
      t.addEventListener('click', () => { done = true; d.close(); res(p.id); });
      grid.appendChild(t);
    }
    if (!grid.children.length) grid.replaceWith(h('p', { class: 'muted' }, 'Import another photo first.'));
  });
}
