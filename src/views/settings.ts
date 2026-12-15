// Settings (appearance, storage), About (credits and licences) and the
// keyboard shortcut sheet.
import { h, icon, fmtBytes, isMac } from '../ui/dom';
import { dialog, segmented, confirmDialog, toast, toggle } from '../ui/controls';
import { store, applyTheme } from '../state';
import { db, storageEstimate, requestPersistence } from '../db/db';

const ACCENTS = [
  ['#0a84ff', 'Blue'], ['#5e5ce6', 'Indigo'], ['#bf5af2', 'Purple'], ['#ff375f', 'Pink'], ['#ff453a', 'Red'],
  ['#ff9f0a', 'Orange'], ['#ffd60a', 'Yellow'], ['#30d158', 'Green'], ['#64d2ff', 'Teal'], ['#8e8e93', 'Graphite'],
];

export function openSettings() {
  const group = (title: string, ...kids: (HTMLElement | null)[]) => h('div', { class: 'settings-group' }, h('div', { class: 'title' }, title), ...kids);
  const row = (label: string, ctl: HTMLElement) => h('div', { class: 'form-row' }, h('label', null, label), ctl);

  const theme = segmented([{ id: 'system', label: 'Automatic' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }], store.prefs.theme, (v) => { store.setPrefs({ theme: v }); applyTheme(); });
  const dots = h('div', { class: 'accent-dots', role: 'radiogroup', 'aria-label': 'Accent colour' });
  const paintDots = () => dots.replaceChildren(...ACCENTS.map(([c, n]) => h('button', {
    class: store.prefs.accent === c ? 'on' : '', style: { background: c }, title: n, 'aria-label': n,
    onclick: () => { store.setPrefs({ accent: c }); applyTheme(); paintDots(); },
  })));
  paintDots();

  const used = h('div', { class: 'caption' }, 'Measuring…');
  const meter = h('div', { class: 'meter' }, h('i', { style: { width: '0%' } }));
  const persist = h('div', { class: 'caption' });
  const refresh = async () => {
    const e = await storageEstimate();
    const n = store.photos.size;
    used.textContent = `${fmtBytes(e.usage)} used by ${n} photo${n === 1 ? '' : 's'} and edits` + (e.quota ? ` · ${fmtBytes(e.quota)} available to this app` : '');
    (meter.firstChild as HTMLElement).style.width = e.quota ? Math.max(1, Math.min(100, (e.usage / e.quota) * 100)) + '%' : '0%';
    const p = await navigator.storage?.persisted?.();
    persist.replaceChildren(p ? h('span', null, icon('lock', 12), ' Storage is protected: the browser won’t clear it to free space.')
      : h('span', null, 'The browser may clear storage when space runs low. ', h('button', { class: 'btn plain sm', onclick: async () => { const ok = await requestPersistence(); toast(ok ? 'Storage protected' : 'The browser didn’t allow it (installing the app usually helps).'); refresh(); } }, 'Protect storage')));
  };
  refresh();

  const clearBtn = h('button', { class: 'btn danger sm' }, icon('trash', 15), 'Delete everything…');
  clearBtn.addEventListener('click', async () => {
    if (!(await confirmDialog('Delete all photos and edits?', 'Every photo, edit, preset and LUT stored by Photojunket on this device will be removed. This can’t be undone.', 'Delete everything', true))) return;
    await store.remove([...store.photos.keys()]);
    for (const s of ['presets', 'luts', 'blobs', 'imports', 'thumbs'] as const) await db.clear(s);
    store.presets = []; store.luts = []; store.shoots.clear();
    store.emit('presets'); store.emit('photos');
    try { const root = await navigator.storage.getDirectory(); await (root as any).removeEntry('originals', { recursive: true }); } catch { /* none */ }
    toast('Everything was deleted');
    refresh();
  });

  dialog({
    title: 'Settings',
    body: [
      group('Appearance', row('Theme', theme.el), row('Accent colour', dots)),
      group('Editing', row('Show clipping warnings', toggleRow('clip')), row('Grid while cropping', toggleRow('grid'))),
      group('Storage', used, meter, persist, h('p', { class: 'caption', style: { margin: '0' } }, 'Originals are kept untouched on this device, in the browser’s private storage. Edits are saved as small sets of settings.'), h('div', null, clearBtn)),
      group('More', h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } },
        h('button', { class: 'btn sm', onclick: () => openShortcuts() }, icon('keyboard', 15), 'Keyboard shortcuts'),
        h('button', { class: 'btn sm', onclick: () => openAbout() }, icon('info', 15), 'About & credits'))),
    ],
  });
}

function toggleRow(k: 'clip' | 'grid') {
  return toggle(store.prefs[k], (v) => store.setPrefs({ [k]: v } as any)).el;
}

export function openAbout() {
  const a = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  dialog({
    title: 'About Photojunket',
    body: h('div', { class: 'about' },
      h('p', null, h('b', null, 'Photojunket'), ' is a private photo editor that runs entirely in your browser. Your photos are stored only on this device and are never uploaded. Edits are non-destructive: originals are never changed.'),
      h('p', { class: 'caption' }, 'Works offline once it has loaded. Install it from your browser’s menu (“Add to Home Screen” or “Install app”) to use it like a regular app.'),
      h('div', { class: 'label-sm', style: { margin: '14px 0 6px' } }, 'Open-source software used'),
      h('div', { class: 'credits' },
        h('div', null, a('https://www.libraw.org/', 'LibRaw'), ' (RAW decoding) — GNU LGPL 2.1 or CDDL 1.0. Copyright © 2008-2024 LibRaw LLC. Used unmodified, compiled to WebAssembly via ', a('https://github.com/ybouane/LibRaw-Wasm', 'LibRaw-Wasm'), ' (ISC). The library is loaded as a separate file, so it can be replaced.'),
        h('div', null, a('https://github.com/strukturag/libheif', 'libheif'), ' and libde265 (HEIC decoding, via ', a('https://github.com/hoppergee/heic-to', 'heic-to'), ') — GNU LGPL 3.0. Only used when the browser can’t open HEIC itself.'),
        h('div', null, a('https://ai.google.dev/edge/mediapipe', 'MediaPipe Tasks Vision'), ' and its segmentation models (DeepLab v3, Selfie Multiclass, Magic Touch) — Apache 2.0. AI masks run on this device.'),
        h('div', null, a('https://lucide.dev', 'Lucide'), ' icons — ISC.'),
        h('div', null, a('https://github.com/101arrowz/fflate', 'fflate'), ' (zip) — MIT.'),
        h('div', null, a('https://github.com/MikeKovarik/exifr', 'exifr'), ' (photo details) — MIT.'),
        h('div', null, a('https://vite.dev', 'Vite'), ' and ', a('https://vite-pwa-org.netlify.app', 'vite-plugin-pwa'), ' / Workbox — MIT.')),
      h('p', { class: 'caption', style: { marginTop: '14px' } }, 'Look names are original and not affiliated with any film or camera brand.')),
  });
}

export function openShortcuts() {
  const m = isMac() ? '⌘' : 'Ctrl';
  const groups: [string, [string, string][]][] = [
    ['Everywhere', [['Library / Edit', 'G / E'], ['Import photos', m + ' O'], ['Export', m + ' ⇧ E'], ['Settings', m + ' ,'], ['Show this list', '?'], ['Toggle sidebar', m + ' \\'] as [string, string]]],
    ['Library', [['Open photo', 'Enter'], ['Culling mode', 'Space'], ['Rate', '1 – 5 (0 clears)'], ['Pick / Reject / Unflag', 'P / X / U'], ['Select all', m + ' A'], ['Info', 'I'], ['Delete', '⌫']]],
    ['Editing', [['Undo / Redo', m + ' Z / ' + m + ' ⇧ Z'], ['Show original (hold)', '\\'], ['Before / after split', 'S'], ['Previous / next photo', '← / →'], ['Zoom to fit / 100%', 'Z'], ['Zoom in / out', m + ' + / ' + m + ' −'], ['Clipping warnings', 'J'], ['Auto-enhance', '⇧ A'], ['Copy / paste settings', m + ' ⇧ C / ' + m + ' ⇧ V'], ['Done', 'Esc']]],
    ['Tools', [['Adjust', 'A'], ['Looks', 'L'], ['Crop', 'C'], ['Masks', 'M'], ['Retouch', 'H'], ['History', 'Y'], ['Reset a slider', 'Double-click'], ['Fine slider steps', 'Hold ⇧']]],
    ['Touch', [['Zoom', 'Pinch'], ['Fit / 100%', 'Double-tap'], ['Undo / Redo', '2 / 3-finger tap'], ['Previous / next', 'Swipe'], ['See original', 'Press and hold']]],
  ];
  dialog({
    title: 'Keyboard shortcuts',
    wide: true,
    body: h('div', { class: 'keys' }, ...groups.flatMap(([g, rows]) => [h('div', { class: 'grp label-sm' }, g), ...rows.flatMap(([a, b]) => [h('span', null, a), h('span', null, ...b.split(' / ').flatMap((k, i) => [i ? ' / ' : '', h('kbd', null, k)]))])]))
  });
}
