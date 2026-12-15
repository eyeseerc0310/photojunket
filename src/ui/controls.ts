// Native-feeling controls: sliders, segmented controls, toggles, sections,
// menus, dialogs/sheets, toasts and tooltips.
import { h, icon, clamp } from './dom';

// ---------- Tooltip ----------

let tipEl: HTMLElement | null = null;
export function showTip(anchor: Element, text: string) {
  hideTip();
  const r = anchor.getBoundingClientRect();
  tipEl = h('div', { class: 'tip' }, text);
  document.body.appendChild(tipEl);
  const t = tipEl.getBoundingClientRect();
  let x = r.left + r.width / 2 - t.width / 2, y = r.top - t.height - 8;
  if (y < 8) y = r.bottom + 8;
  x = clamp(x, 8, innerWidth - t.width - 8);
  tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
}
export function hideTip() { tipEl?.remove(); tipEl = null; }

/** Hover tooltip on desktop, tap-to-show on touch. */
export function tip<T extends HTMLElement>(el: T, text: string): T {
  el.setAttribute('aria-label', text);
  let timer: any;
  el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') timer = setTimeout(() => showTip(el, text), 550); });
  el.addEventListener('pointerleave', () => { clearTimeout(timer); hideTip(); });
  el.addEventListener('pointerdown', () => { clearTimeout(timer); hideTip(); });
  return el;
}

function helpIcon(text: string) {
  const b = h('span', { class: 'help', role: 'button', tabindex: -1 }, icon('help', 13));
  b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') showTip(b, text); });
  b.addEventListener('pointerleave', hideTip);
  b.addEventListener('click', (e) => { e.stopPropagation(); showTip(b, text); setTimeout(hideTip, 3500); });
  return b;
}

// ---------- Slider ----------

export interface SliderOpts {
  label: string; min: number; max: number; step: number; value: number; def?: number;
  fmt?: (v: number) => string; help?: string; centre?: boolean; gradient?: string;
  onInput: (v: number) => void; onCommit: (v: number) => void;
}

export function slider(o: SliderOpts) {
  const def = o.def ?? (o.centre ? 0 : o.min > 0 ? o.min : 0);
  let v = o.value;
  const fmt = o.fmt ?? ((x: number) => String(Math.round(x)));
  const rail = h('div', { class: 'rail', style: o.gradient ? { background: o.gradient } : undefined });
  const fill = h('div', { class: 'fill' });
  const knob = h('div', { class: 'knob' });
  const track = h('div', { class: 'track', tabindex: 0, role: 'slider', 'aria-label': o.label }, rail, o.centre ? h('div', { class: 'tick' }) : null, fill, knob);
  const val = h('button', { class: 'val', title: 'Tap to type a value' }, fmt(v));
  const el = h('div', { class: 'slider' + (o.gradient ? ' grad' : '') },
    h('div', { class: 'head' }, h('span', { class: 'name' }, o.label), o.help ? helpIcon(o.help) : null, val),
    track);
  const pct = (x: number) => (x - o.min) / (o.max - o.min);
  const paint = () => {
    const p = clamp(pct(v), 0, 1);
    knob.style.left = p * 100 + '%';
    const z = o.centre ? clamp(pct(0), 0, 1) : 0;
    fill.style.left = Math.min(p, z) * 100 + '%';
    fill.style.width = Math.abs(p - z) * 100 + '%';
    val.textContent = fmt(v);
    el.classList.toggle('changed', Math.abs(v - def) > 1e-9);
    track.setAttribute('aria-valuenow', String(v));
  };
  const snap = (x: number) => {
    x = clamp(x, o.min, o.max);
    x = Math.round(x / o.step) * o.step;
    if (o.centre && Math.abs(x) < (o.max - o.min) * 0.008) x = 0; // gentle detent at zero
    return +x.toFixed(4);
  };
  const setV = (x: number, commit = false) => {
    const n = snap(x);
    if (n !== v) { v = n; paint(); o.onInput(v); }
    if (commit) o.onCommit(v);
  };
  let drag: { id: number; x0: number; v0: number; w: number } | null = null;
  let lastTap = 0;
  track.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const now = performance.now();
    if (now - lastTap < 300) { setV(def, true); lastTap = 0; return; }
    lastTap = now;
    const r = track.getBoundingClientRect();
    const onKnob = Math.abs(e.clientX - (r.left + pct(v) * r.width)) < 16;
    if (!onKnob) setV(o.min + ((e.clientX - r.left) / r.width) * (o.max - o.min));
    drag = { id: e.pointerId, x0: e.clientX, v0: v, w: r.width };
    track.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
  });
  track.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    // holding Shift (or Alt) gives fine control
    const k = e.shiftKey || e.altKey ? 0.15 : 1;
    setV(drag.v0 + ((e.clientX - drag.x0) / drag.w) * (o.max - o.min) * k);
  });
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    el.classList.remove('dragging');
    o.onCommit(v);
  };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
  el.querySelector('.name')!.addEventListener('dblclick', () => setV(def, true));
  track.addEventListener('keydown', (e) => {
    const big = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { setV(v + o.step * big, true); e.preventDefault(); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { setV(v - o.step * big, true); e.preventDefault(); }
  });
  val.addEventListener('click', () => {
    const input = h('input', { class: 'val', type: 'text', inputmode: 'decimal', value: String(+v.toFixed(2)) }) as HTMLInputElement;
    val.replaceWith(input);
    input.focus(); input.select();
    let finished = false;
    const done = (ok: boolean) => {
      if (finished || !input.isConnected) return;
      finished = true; // replaceWith fires blur, which would call this again
      input.replaceWith(val);
      const n = parseFloat(input.value.replace(',', '.').replace('−', '-'));
      if (ok && !isNaN(n)) setV(n, true);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); });
    input.addEventListener('blur', () => done(true));
  });
  paint();
  return { el, set(x: number) { v = x; paint(); }, get: () => v };
}

// ---------- Segmented control ----------

export function segmented<T extends string>(items: { id: T; label?: string; icon?: string; title?: string }[], value: T, onChange: (v: T) => void, cls = '') {
  const pill = h('div', { class: 'pill' });
  const el = h('div', { class: 'seg ' + cls, role: 'tablist' }, pill);
  const btns = items.map((it) => {
    const b = h('button', { role: 'tab', 'data-id': it.id }, it.icon ? icon(it.icon, 16) : null, it.label ?? null);
    if (it.title) tip(b, it.title);
    b.addEventListener('click', () => { if (value !== it.id) { set(it.id); onChange(it.id); } });
    el.appendChild(b);
    return b;
  });
  const place = () => {
    const i = items.findIndex((x) => x.id === value);
    btns.forEach((b, j) => { b.classList.toggle('on', i === j); b.setAttribute('aria-selected', String(i === j)); });
    const b = btns[i];
    if (!b || !b.offsetWidth) { pill.style.opacity = '0'; return; }
    pill.style.opacity = '1';
    pill.style.left = b.offsetLeft + 'px';
    pill.style.width = b.offsetWidth + 'px';
  };
  const set = (v: T) => { value = v; place(); };
  new ResizeObserver(place).observe(el);
  requestAnimationFrame(place);
  return { el, set };
}

// ---------- Toggle ----------

export function toggle(checked: boolean, onChange: (v: boolean) => void, label?: string) {
  const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': label }) as HTMLInputElement;
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const el = h('label', { class: 'toggle' }, input, h('span'));
  return { el, set: (v: boolean) => { input.checked = v; } };
}

// ---------- Section ----------

export function section(o: { id: string; title: string; edited?: () => boolean; onReset?: () => void; body: (HTMLElement | null)[]; open?: boolean; extra?: HTMLElement }) {
  const key = 'pj.sec.' + o.id;
  const stored = localStorage.getItem(key);
  const open = stored == null ? o.open ?? true : stored === '1';
  const reset = o.onReset ? tip(h('button', { class: 'icon-btn sm sec-reset', onclick: (e: Event) => { e.stopPropagation(); o.onReset!(); } }, icon('reset', 15)), 'Reset ' + o.title) : null;
  const head = h('div', { class: 'sec-head', role: 'button', 'aria-expanded': String(open) },
    h('span', { class: 'grow' }, o.title), h('span', { class: 'dot' }), o.extra ?? null, reset, h('span', { class: 'chev' }, icon('down', 16)));
  const body = h('div', { class: 'sec-body' }, ...o.body);
  const el = h('section', { class: 'section' + (open ? '' : ' closed') }, head, body);
  head.addEventListener('click', () => {
    const c = el.classList.toggle('closed');
    head.setAttribute('aria-expanded', String(!c));
    localStorage.setItem(key, c ? '0' : '1');
  });
  const refresh = () => el.classList.toggle('edited', !!o.edited?.());
  refresh();
  return { el, body, refresh };
}

/** "More" disclosure inside a section. */
export function more(label: string, content: HTMLElement[], id: string) {
  const key = 'pj.more.' + id;
  let open = localStorage.getItem(key) === '1';
  const wrap = h('div', { class: 'col', style: { gap: '2px' } }, ...content);
  const btn = h('button', { class: 'btn plain sm more-btn' });
  const paint = () => { wrap.classList.toggle('hidden', !open); btn.textContent = open ? 'Less' : label; };
  btn.addEventListener('click', () => { open = !open; localStorage.setItem(key, open ? '1' : '0'); paint(); });
  paint();
  return [wrap, btn];
}

// ---------- Popover menus ----------

export interface MenuItem { label?: string; icon?: string; onClick?: () => void; checked?: boolean; danger?: boolean; sep?: boolean; heading?: string; disabled?: boolean; keep?: boolean }

let openPop: { el: HTMLElement; close: () => void } | null = null;
export function closePopover() { openPop?.close(); }

export function popover(anchor: Element | { x: number; y: number }, content: HTMLElement, opts: { pad?: boolean; onClose?: () => void; align?: 'start' | 'end' | 'center' } = {}) {
  closePopover();
  const el = h('div', { class: 'popover' + (opts.pad ? ' pad' : '') }, content);
  document.body.appendChild(el);
  const r = 'getBoundingClientRect' in anchor ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0, height: 0 };
  const p = el.getBoundingClientRect();
  let x = opts.align === 'end' ? r.right - p.width : opts.align === 'start' ? r.left : r.left + r.width / 2 - p.width / 2;
  let y = r.bottom + 6;
  if (y + p.height > innerHeight - 8) y = Math.max(8, r.top - p.height - 6);
  x = clamp(x, 8, innerWidth - p.width - 8);
  el.style.left = x + 'px'; el.style.top = y + 'px';
  const onDown = (e: PointerEvent) => { if (!el.contains(e.target as Node) && !(('contains' in anchor) && (anchor as Element).contains(e.target as Node))) close(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); } };
  setTimeout(() => { addEventListener('pointerdown', onDown, true); addEventListener('keydown', onKey, true); });
  const close = () => {
    removeEventListener('pointerdown', onDown, true); removeEventListener('keydown', onKey, true);
    el.remove(); if (openPop?.el === el) openPop = null; opts.onClose?.();
  };
  openPop = { el, close };
  return close;
}

export function menu(anchor: Element | { x: number; y: number }, items: MenuItem[], align: 'start' | 'end' | 'center' = 'start') {
  const box = h('div', { role: 'menu' });
  let close = () => {};
  for (const it of items) {
    if (it.sep) { box.appendChild(h('div', { class: 'menu-sep' })); continue; }
    if (it.heading) { box.appendChild(h('div', { class: 'menu-label' }, it.heading)); continue; }
    const b = h('button', { class: 'menu-item' + (it.danger ? ' danger' : ''), role: 'menuitem', disabled: it.disabled },
      it.icon ? icon(it.icon, 16) : null, h('span', { class: 'grow' }, it.label ?? ''), it.checked ? h('span', { class: 'check' }, icon('check', 15)) : null);
    b.addEventListener('click', () => { if (!it.keep) close(); it.onClick?.(); });
    box.appendChild(b);
  }
  close = popover(anchor, box, { align });
  return close;
}

// ---------- Dialog / bottom sheet ----------

export function dialog(o: { title: string; body: HTMLElement | HTMLElement[]; foot?: HTMLElement[]; onClose?: () => void; wide?: boolean }) {
  const scrim = h('div', { class: 'scrim' });
  const closeBtn = h('button', { class: 'icon-btn sm', 'aria-label': 'Close' }, icon('x', 17));
  const el = h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title, style: o.wide ? { width: 'min(760px, calc(100vw - 32px))' } : undefined },
    h('div', { class: 'd-head' }, h('div', { class: 'title' }, o.title), closeBtn),
    h('div', { class: 'd-body scroll' }, ...(Array.isArray(o.body) ? o.body : [o.body])),
    o.foot?.length ? h('div', { class: 'd-foot' }, ...o.foot) : null);
  document.body.append(scrim, el);
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  addEventListener('keydown', onKey, true);
  const close = () => { removeEventListener('keydown', onKey, true); scrim.remove(); el.remove(); o.onClose?.(); };
  scrim.addEventListener('click', close);
  closeBtn.addEventListener('click', close);
  // swipe down to dismiss on phones
  let y0 = -1;
  el.addEventListener('pointerdown', (e) => { if ((e.target as HTMLElement).closest('.d-head') || e.clientY - el.getBoundingClientRect().top < 24) y0 = e.clientY; });
  el.addEventListener('pointerup', (e) => { if (y0 >= 0 && e.clientY - y0 > 80 && innerWidth <= 640) close(); y0 = -1; });
  return { el, close };
}

export function confirmDialog(title: string, text: string, ok: string, danger = false): Promise<boolean> {
  return new Promise((res) => {
    let done = false;
    const yes = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary') }, ok);
    const no = h('button', { class: 'btn' }, 'Cancel');
    const d = dialog({ title, body: h('p', { class: 'muted', style: { margin: '0' } }, text), foot: [no, yes], onClose: () => { if (!done) res(false); } });
    yes.addEventListener('click', () => { done = true; d.close(); res(true); });
    no.addEventListener('click', () => { done = true; d.close(); res(false); });
  });
}

export function promptDialog(title: string, value: string, ok = 'Save'): Promise<string | null> {
  return new Promise((res) => {
    let done = false;
    const input = h('input', { class: 'text-input', type: 'text', value }) as HTMLInputElement;
    const yes = h('button', { class: 'btn primary' }, ok);
    const no = h('button', { class: 'btn' }, 'Cancel');
    const d = dialog({ title, body: input, foot: [no, yes], onClose: () => { if (!done) res(null); } });
    const go = () => { done = true; d.close(); res(input.value.trim() || null); };
    yes.addEventListener('click', go);
    no.addEventListener('click', () => { done = true; d.close(); res(null); });
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') go(); });
    setTimeout(() => { input.focus(); input.select(); }, 50);
  });
}

// ---------- Toasts ----------

let toastBox: HTMLElement | null = null;
export function toast(text: string, o: { progress?: boolean; ms?: number; action?: { label: string; run: () => void } } = {}) {
  if (!toastBox) { toastBox = h('div', { class: 'toasts', 'aria-live': 'polite' }); document.body.appendChild(toastBox); }
  const label = h('span', null, text);
  const bar = o.progress ? h('div', { class: 'progress' }, h('i', { style: { width: '0%' } })) : null;
  const act = o.action ? h('button', { class: 'btn plain sm', onclick: () => { o.action!.run(); close(); } }, o.action.label) : null;
  const el = h('div', { class: 'toast' }, o.progress ? h('div', { class: 'spinner' }) : null, label, bar, act);
  toastBox.appendChild(el);
  let t: any;
  const close = () => { clearTimeout(t); el.classList.add('out'); setTimeout(() => el.remove(), 300); };
  if (!o.progress) t = setTimeout(close, o.ms ?? 2600);
  return {
    update(p: number, txt?: string) { if (bar) (bar.firstChild as HTMLElement).style.width = Math.round(p * 100) + '%'; if (txt) label.textContent = txt; },
    done(txt?: string, ms = 2200) { if (txt) label.textContent = txt; el.querySelector('.spinner')?.remove(); bar?.remove(); t = setTimeout(close, ms); },
    close,
  };
}
