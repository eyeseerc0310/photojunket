// Photojunket: app shell. Toolbar (Library / Edit, undo, redo, compare,
// export, Done), keyboard shortcuts, drag-and-drop import, offline support.
import './styles.css';
import { h, icon, isMac, isNarrow } from './ui/dom';
import { segmented, tip, menu, toast, closePopover, type MenuItem } from './ui/controls';
import { store, applyTheme, sidebarOpen, toggleSidebar } from './state';
import { Renderer } from './gl/renderer';
import { Library, pickFiles, runImport } from './views/library';
import { Editor } from './views/editor';
import { openCull } from './views/cull';
import { openExport } from './views/export';
import { openSettings, openShortcuts } from './views/settings';
import { copySettings, pasteSettings, lookMenu, deletePhotos, rate, flag, resetEdits, hasClipboard } from './views/batch';
import { autoEnhance } from './tools/auto';
import { promptDialog } from './ui/controls';
import { requestPersistence } from './db/db';

async function boot() {
  applyTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  const app = document.getElementById('app')!;
  const canvas = document.createElement('canvas');
  let renderer: Renderer;
  try { renderer = new Renderer(canvas); }
  catch (e: any) {
    app.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'col', style: { alignItems: 'center', maxWidth: '420px', textAlign: 'center' } },
      icon('image', 40, 1.25), h('div', { class: 'title' }, 'This browser can’t run Photojunket'), h('p', { class: 'muted' }, 'It needs WebGL 2 for GPU editing. Try a current version of Safari, Chrome, Edge or Firefox.'))));
    document.querySelector('.splash')?.classList.add('out');
    return;
  }
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); toast('The graphics processor was reset. Reloading the photo…', { ms: 4000 }); });
  canvas.addEventListener('webglcontextrestored', () => location.reload());

  await store.load();
  const library = new Library();
  const editor = new Editor(renderer);
  const main = h('main', { class: 'main' }, library.el, editor.el);

  // ---------- toolbar ----------
  const modeSeg = segmented([{ id: 'library', label: 'Library' }, { id: 'edit', label: 'Edit' }], store.mode, (v) => setMode(v));
  const left = h('div', { class: 'row', style: { gap: '2px', flex: '1', minWidth: '0' } });
  const right = h('div', { class: 'row', style: { gap: '2px', flex: '1', minWidth: '0', justifyContent: 'flex-end' } });
  const toolbar = h('header', { class: 'toolbar material hairline-b' }, left, h('div', { class: 'tb-center' }, modeSeg.el), right);
  app.replaceChildren(toolbar, main);

  const ib = (ic: string, label: string, onclick: (e: MouseEvent) => void, o: { disabled?: boolean; on?: boolean; cls?: string } = {}) => {
    const b = tip(h('button', { class: 'icon-btn' + (o.on ? ' on' : '') + (o.cls ? ' ' + o.cls : ''), 'aria-label': label, disabled: !!o.disabled }, icon(ic, 20)), label);
    b.addEventListener('click', onclick);
    return b;
  };
  const offline = h('span', { class: 'offline-pill hidden', title: 'You’re offline. Everything still works.' }, icon('wifiOff', 13), h('span', { class: 'hide-phone' }, 'Offline'));
  const paintOffline = () => offline.classList.toggle('hidden', navigator.onLine);
  window.addEventListener('online', paintOffline); window.addEventListener('offline', paintOffline); paintOffline();

  const targets = () => (store.mode === 'edit' && editor.session ? (editor.syncOn && store.selection.size > 1 ? store.targets() : [editor.session.photo.id]) : store.targets());

  const moreMenu = (anchor: Element) => {
    const s = editor.session;
    const items: MenuItem[] = [];
    if (store.mode === 'edit' && s) {
      if (isNarrow()) items.push(
        { label: 'Export…', icon: 'share', onClick: () => openExport(targets(), renderer, s) },
        { label: 'Before / after', icon: 'compare', checked: editor.stage.split != null, onClick: () => editor.toggleSplit() },
        { label: 'Compare…', icon: 'compare', onClick: () => setTimeout(() => editor.compareMenu(anchor), 0) },
        { label: 'Show photos', icon: 'sidebar', checked: sidebarOpen(), onClick: () => toggleSidebar() },
        { sep: true });
      items.push(
        { label: 'Auto-enhance', icon: 'wand', onClick: () => autoEnhance(s, renderer) },
        { label: 'Copy settings…', icon: 'copy', onClick: () => copySettings(s.s, s.photo.id) },
        { label: 'Paste settings', icon: 'paste', disabled: !hasClipboard(), onClick: () => pasteSettings([s.photo.id], renderer, s) },
        { label: 'Save snapshot…', icon: 'bookmark', onClick: async () => { const n = await promptDialog('Save snapshot', 'Version ' + ((s.photo.snapshots?.length ?? 0) + 1)); if (n) { await s.snapshot(n); toast('Snapshot saved'); } } },
        { label: 'Revert to original', icon: 'reset', onClick: () => s.resetAll() },
        { sep: true });
    } else {
      const n = store.targets().length;
      items.push(
        { label: 'Import photos…', icon: 'plus', onClick: () => pickFiles() },
        { label: 'Culling mode', icon: 'expand', disabled: !store.photos.size, onClick: () => openCull(undefined, (id) => openEditor(id)) },
        { label: 'Select all', icon: 'check', onClick: () => { store.selecting = true; store.select(store.ordered().map((p) => p.id)); library.paintBar(); } },
        ...(n ? [{ label: `Paste settings to ${n}`, icon: 'paste', disabled: !hasClipboard(), onClick: () => pasteSettings(store.targets(), renderer, null, true) },
          { label: `Revert ${n} to original`, icon: 'reset', onClick: () => resetEdits(store.targets(), renderer, null) }] as MenuItem[] : []),
        { sep: true });
    }
    items.push(
      { label: 'Keyboard shortcuts', icon: 'keyboard', onClick: () => openShortcuts() },
      { label: 'Settings', icon: 'settings', onClick: () => openSettings() });
    menu(anchor, items, 'end');
  };

  const paintToolbar = () => {
    modeSeg.set(store.mode);
    const s = editor.session;
    if (store.mode === 'edit') {
      const narrow = isNarrow();
      const undo = ib('undo', 'Undo', () => s?.undo(), { disabled: !s?.canUndo() });
      const redo = ib('redo', 'Redo', () => s?.redo(), { disabled: !s?.canRedo() });
      const sync = editor.syncOn ? [h('button', { class: 'btn sm primary', style: { marginLeft: '6px' }, title: 'Edits are copied to every selected photo', onclick: () => { editor.syncOn = false; paintToolbar(); toast('Sync off'); } }, icon('copy', 14), h('span', { class: 'hide-phone' }, `Syncing ${store.selection.size}`), icon('x', 13))] : [];
      const side = ib('sidebar', `Photos (${isMac() ? '⌘' : 'Ctrl '}\\)`, () => toggleSidebar(), { on: sidebarOpen() });
      // narrow phones: undo/redo on the left, export in the More menu
      left.replaceChildren(...(narrow ? [undo, redo] : [side]), ...sync, offline);
      right.replaceChildren(
        ...(narrow ? [] : [undo, redo]),
        ib('compare', 'Compare', (e) => editor.compareMenu(e.currentTarget as Element), { on: !!(editor.stage.split != null || editor.stage.compare), cls: 'hide-phone' }),
        ...(narrow ? [] : [ib('share', 'Export', () => openExport(targets(), renderer, editor.session), { disabled: !s })]),
        ib('more', 'More', (e) => moreMenu(e.currentTarget as Element)),
        h('button', { class: 'btn primary sm', style: { marginLeft: '4px' }, onclick: () => setMode('library') }, 'Done'));
    } else {
      left.replaceChildren(
        ib('plus', 'Import photos', () => pickFiles()),
        ib('settings', 'Settings', () => openSettings(), { cls: 'hide-phone' }),
        offline);
      right.replaceChildren(
        ib('expand', 'Culling mode (Space)', () => openCull(undefined, (id) => openEditor(id)), { disabled: !store.photos.size, cls: 'hide-phone' }),
        ib('share', 'Export', () => openExport(store.targets(), renderer, null), { disabled: !store.targets().length }),
        ib('more', 'More', (e) => moreMenu(e.currentTarget as Element)));
    }
  };
  editor.onChange = () => { if (store.mode === 'edit') paintToolbar(); };
  store.on('selection', paintToolbar);
  store.on('current', paintToolbar);
  store.on('prefs', paintToolbar);
  matchMedia('(max-width: 560px)').addEventListener('change', paintToolbar);
  store.on('photos', paintToolbar);

  // ---------- modes ----------
  async function openEditor(id: string) {
    store.setMode('edit');
    library.el.classList.add('hidden');
    editor.el.classList.remove('hidden');
    editor.paintFilm();
    paintToolbar();
    await editor.open(id);
    paintToolbar();
  }
  async function setMode(m: 'library' | 'edit') {
    closePopover();
    if (m === 'edit') {
      const id = editor.session?.photo.id ?? store.current ?? store.targets()[0] ?? store.ordered()[0]?.id;
      if (!id) { modeSeg.set('library'); toast('Import a photo to start editing.'); return; }
      await openEditor(id);
    } else {
      await editor.close();
      editor.syncOn = false;
      store.setMode('library');
      editor.el.classList.add('hidden');
      library.el.classList.remove('hidden');
      paintToolbar();
    }
  }
  editor.el.classList.add('hidden');
  library.onOpen = (id) => { store.setCurrent(id); openEditor(id); };
  library.onCull = (id) => openCull(id, (x) => openEditor(x));
  library.onBatch = (a, anchor) => {
    const ids = store.targets();
    if (a.startsWith('rate:')) rate(ids, +a.slice(5));
    else if (a === 'pick') flag(ids, 1);
    else if (a === 'reject') flag(ids, -1);
    else if (a === 'paste') pasteSettings(ids, renderer, null, true);
    else if (a === 'look' && anchor) lookMenu(anchor, ids, renderer, null);
    else if (a === 'export') openExport(ids, renderer, null);
    else if (a === 'delete') deletePhotos(ids);
    else if (a === 'edit') { editor.syncOn = ids.length > 1; openEditor(ids[0]); if (ids.length > 1) toast(`Editing ${ids.length} photos together: changes are copied to all of them.`, { ms: 4000 }); }
  };
  library.paint();
  paintToolbar();

  // ---------- drag and drop, paste, file handling ----------
  let dragDepth = 0;
  const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; dragDepth++; document.body.classList.add('drag-over'); });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('drag-over'); } });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0; document.body.classList.remove('drag-over');
    const files = [...(e.dataTransfer?.files ?? [])];
    if (store.mode === 'edit') await setMode('library');
    runImport(files);
  });
  window.addEventListener('paste', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea')) return;
    const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); runImport(files); }
  });
  if ('launchQueue' in window) (window as any).launchQueue.setConsumer(async (p: any) => {
    if (!p.files?.length) return;
    const files = await Promise.all(p.files.map((f: any) => f.getFile()));
    const added = await runImport(files);
    if (added?.length === 1) openEditor(added[0].id);
  });

  // ---------- keyboard ----------
  let holding = false;
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('input:not([type=range]):not([type=checkbox]), textarea, [contenteditable]')) return;
    if (document.querySelector('.dialog, .cull')) return;
    const mod = isMac() ? e.metaKey : e.ctrlKey;
    const k = e.key;
    const kl = k.toLowerCase();
    const s = editor.session;
    const done = () => { e.preventDefault(); e.stopPropagation(); };
    if (t.closest('[role=slider]') && k.startsWith('Arrow')) return;
    // global
    if (k === '?') { done(); openShortcuts(); return; }
    if (mod && kl === 'o') { done(); pickFiles(); return; }
    if (mod && e.shiftKey && kl === 'e') { done(); openExport(store.mode === 'edit' ? targets() : store.targets(), renderer, editor.session); return; }
    if (mod && k === ',') { done(); openSettings(); return; }
    if (mod && k === '\\') { done(); toggleSidebar(); return; }
    if (!mod && !e.altKey && kl === 'g' && store.mode === 'edit') { done(); setMode('library'); return; }
    if (!mod && !e.altKey && kl === 'e' && !e.shiftKey && store.mode === 'library') { done(); setMode('edit'); return; }

    if (store.mode === 'edit' && s) {
      if (editor.key(e)) { done(); return; }
      if (mod && kl === 'z') { done(); if (e.shiftKey) s.redo(); else s.undo(); return; }
      if (mod && kl === 'y') { done(); s.redo(); return; }
      if (mod && e.shiftKey && kl === 'c') { done(); copySettings(s.s, s.photo.id); return; }
      if (mod && e.shiftKey && kl === 'v') { done(); pasteSettings([s.photo.id], renderer, s); return; }
      if (mod && (k === '=' || k === '+')) { done(); editor.stage.zoomBy(1.5); return; }
      if (mod && k === '-') { done(); editor.stage.zoomBy(1 / 1.5); return; }
      if (mod && k === '0') { done(); editor.stage.fit(); return; }
      if (mod || e.altKey) return;
      if (k === '\\') { done(); if (!holding) { holding = true; editor.stage.holdOriginal(true); } return; }
      if (k === 'Escape') { done(); if (editor.stage.compare || editor.stage.split != null) { editor.compareOff(); if (editor.stage.split != null) editor.toggleSplit(); } else setMode('library'); return; }
      if (k === 'ArrowRight') { done(); editor.step(1); return; }
      if (k === 'ArrowLeft') { done(); editor.step(-1); return; }
      if (kl === 's' && !e.shiftKey) { done(); editor.toggleSplit(); return; }
      if (kl === 'z') { done(); editor.stage.toggle100(); return; }
      if (kl === 'j') { done(); store.setPrefs({ clip: !store.prefs.clip }); editor.stage.draw(); return; }
      if (e.shiftKey && kl === 'a') { done(); autoEnhance(s, renderer); return; }
      const tool = ({ a: 'adjust', l: 'looks', c: 'crop', m: 'masks', h: 'heal', y: 'history' } as Record<string, string>)[kl];
      if (tool && !e.shiftKey) { done(); editor.openTool(tool as any); return; }
      if (/^[0-5]$/.test(k)) { done(); rate([s.photo.id], +k); return; }
      if (kl === 'p') { done(); flag([s.photo.id], 1); return; }
      if (kl === 'x') { done(); flag([s.photo.id], -1); return; }
      if (kl === 'u') { done(); store.update(s.photo.id, { flag: 0 }); return; }
      return;
    }
    if (store.mode === 'library') {
      const ids = store.targets();
      if (mod && kl === 'a') { done(); store.selecting = true; store.select(store.ordered().map((p) => p.id)); library.paintBar(); return; }
      if (mod && e.shiftKey && kl === 'v') { done(); if (ids.length) pasteSettings(ids, renderer, null, true); return; }
      if (mod || e.altKey) return;
      if (k === ' ') { done(); openCull(store.current ?? ids[0], (id) => openEditor(id)); return; }
      if (k === 'Enter' && ids.length === 1 && !t.closest('.tile')) { done(); openEditor(ids[0]); return; }
      if (k === 'Escape') { done(); store.select([]); store.selecting = false; library.paintBar(); return; }
      if (kl === 'i') { done(); store.setPrefs({ info: !store.prefs.info }); return; }
      if (k === 'ArrowRight' || k === 'ArrowLeft') {
        const list = store.ordered();
        const i = list.findIndex((p) => p.id === store.current);
        const n = list[Math.max(0, Math.min(list.length - 1, i + (k === 'ArrowRight' ? 1 : -1)))];
        if (n) { done(); store.setCurrent(n.id); store.select([n.id]); document.querySelector(`.lib-scroll .tile[data-id="${n.id}"]`)?.scrollIntoView({ block: 'nearest' }); }
        return;
      }
      if (!ids.length) return;
      if (/^[0-5]$/.test(k)) { done(); rate(ids, +k); return; }
      if (kl === 'p') { done(); flag(ids, 1); return; }
      if (kl === 'x') { done(); flag(ids, -1); return; }
      if (kl === 'u') { done(); ids.forEach((id) => store.update(id, { flag: 0 })); return; }
      if (k === 'Backspace' || k === 'Delete') { done(); deletePhotos(ids); return; }
    }
  });
  window.addEventListener('keyup', (e) => { if (e.key === '\\' && holding) { holding = false; editor.stage.holdOriginal(false); } });
  window.addEventListener('blur', () => { if (holding) { holding = false; editor.stage.holdOriginal(false); } });

  // save before the page goes away
  window.addEventListener('pagehide', () => { editor.session?.saveNow(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) editor.session?.saveNow(); });

  // ---------- offline / updates ----------
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    const { registerSW } = await import('virtual:pwa-register');
    const update = registerSW({
      onNeedRefresh() { toast('A new version is ready', { ms: 20000, action: { label: 'Reload', run: async () => { await editor.session?.saveNow(); update(true); } } }); },
      onOfflineReady() { toast('Ready to work offline'); },
    });
  }
  if (store.photos.size) requestPersistence();
  document.querySelector('.splash')?.classList.add('out');
  setTimeout(() => document.querySelector('.splash')?.remove(), 600);
}

boot();
