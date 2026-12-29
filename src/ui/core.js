// Small helpers. Everything on screen is built from text nodes. No HTML string is ever parsed, and the page's policy forbids it.
import { ICONS } from './icons.js';

const NS = 'http://www.w3.org/2000/svg';
export const $ = (s, el = document) => el.querySelector(s);
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += ` ${v}`;
    else if (k === 'vars') for (const [n, x] of Object.entries(v)) el.style.setProperty(n, x);
    else if (['value', 'checked', 'disabled', 'hidden', 'open', 'selected', 'indeterminate'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
export function add(el, kids) { for (const k of kids.flat(9)) if (k !== null && k !== undefined && k !== false && k !== '') el.append(k instanceof Node ? k : String(k)); return el; }
export function svg(tag, attrs, ...kids) { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs ?? {})) el.setAttribute(k, v); for (const k of kids) if (k) el.append(k); return el; }
export const icon = (name, size = 16) => svg('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': size > 18 ? 1.6 : 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'icon' }, ...(ICONS[name] ?? []).map(([t, a]) => svg(t, a)));

export const SOURCES = ['user', 'agent', 'repo', 'external'];
export const WHO = { user: 'You', agent: 'An agent', repo: 'Project files', external: 'Outside text' };
export const BY = { user: 'Said by you', agent: 'Noted by an agent', repo: 'Read in the project files', external: 'From outside text' };

/** The flower. One petal per fifth of what is known, coloured by who it came from. */
export function petals(by) {
  const total = SOURCES.reduce((n, s) => n + (by[s] ?? 0), 0) || 1;
  const own = SOURCES.filter((s) => by[s]).map((s) => ({ s, n: Math.max(1, Math.floor((by[s] / total) * 5)), rest: ((by[s] / total) * 5) % 1 }));
  let sum = own.reduce((n, x) => n + x.n, 0);
  while (sum < 5) { own.sort((a, b) => b.rest - a.rest); own[0].n++; own[0].rest = -1; sum++; if (own.every((x) => x.rest < 0)) own.forEach((x) => { x.rest = 0; }); }
  while (sum > 5) { own.sort((a, b) => b.n - a.n); own[0].n--; sum--; }
  own.sort((a, b) => SOURCES.indexOf(a.s) - SOURCES.indexOf(b.s));
  return own.flatMap((x) => Array(x.n).fill(x.s));
}
export function flower(by, size = 16, label) {
  const list = petals(typeof by === 'string' ? { [by]: 1 } : by);
  return svg('svg', { viewBox: '-10 -10 20 20', width: size, height: size, class: 'flower', ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }) },
    ...list.map((s, i) => { const a = (i / 5) * Math.PI * 2 - Math.PI / 2; return svg('circle', { cx: (Math.cos(a) * 5).toFixed(2), cy: (Math.sin(a) * 5).toFixed(2), r: 4.4, class: `p-${s}` }); }),
    svg('circle', { r: 2.7, class: 'eye' }));
}

/** Text with `code` spans set as code. */
export function rich(text) { return text.split(/(`[^`\n]{1,200}`)/g).map((p) => (/^`.*`$/.test(p) ? h('code', null, p.slice(1, -1)) : p)); }

const DAY = 864e5;
const F = (o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o });
const day = F({ day: 'numeric', month: 'short' }), full = F({ day: 'numeric', month: 'short', year: 'numeric' }), mon = F({ month: 'long', year: 'numeric' });
const clock = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export function when(d) {
  const t = Date.parse(d);
  if (!Number.isFinite(t)) return '';
  const n = Math.floor(Date.now() / DAY) - Math.floor(t / DAY);
  if (n <= 0) return 'today';
  if (n === 1) return 'yesterday';
  if (n < 7) return `${n} days ago`;
  return new Date(t).getUTCFullYear() === new Date().getUTCFullYear() ? day.format(t) : full.format(t);
}
export const date = (d) => full.format(typeof d === 'number' ? d : Date.parse(d));
export const month = (d) => mon.format(Date.parse(d));
export const time = (d) => clock.format(Date.parse(d));
const NUM = new Intl.NumberFormat('en');
export const num = (n) => NUM.format(n);
export const count = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

// ---- state and server ----
export const S = { token: null, bank: null, banks: [], admin: true, info: null };
try { S.token = sessionStorage.getItem('fmk-token'); S.bank = localStorage.getItem('fmk-bank'); } catch { /* storage can be off */ }
export const keep = (k, v, long) => { try { (long ? localStorage : sessionStorage).setItem(k, v); } catch { /* storage can be off */ } };
export async function api(method, path, body, raw) {
  const r = await fetch(path.startsWith('/v1') ? path : `/v1/banks/${encodeURIComponent(S.bank)}${path}`, { method, headers: { authorization: `Bearer ${S.token}`, ...(raw ? { 'content-type': 'application/octet-stream' } : body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { S.token = null; keep('fmk-token', ''); dispatchEvent(new Event('fmk-gate')); }
  if (!r.ok) throw Object.assign(new Error(d.error ?? `The server answered ${r.status}`), { status: r.status });
  return d;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export async function finished(job, tick) {
  for (let i = 0; ; i++) {
    const j = await get(`/v1/jobs/${job.id}`);
    if (j.state === 'done') return j.result;
    if (j.state === 'failed') throw new Error(j.error);
    if (j.state === 'cancelled') throw new Error('Cancelled');
    tick?.(j);
    await new Promise((r) => setTimeout(r, Math.min(200 + i * 100, 1500)));
  }
}

// ---- small pieces ----
export const btn = (label, onclick, o = {}) => h('button.btn', { type: 'button', class: o.kind, onclick, disabled: o.disabled, 'aria-label': o.icon && !label ? o.name : undefined, title: o.icon && !label ? o.name : undefined }, o.icon && icon(o.icon), label && h('span', null, label));
export const empty = (title, text, ...more) => h('div.empty', null, flower({ user: 1 }, 40), h('h3', null, title), text && h('p', null, text), more);
let live;
export function say(text, bad, undo) {
  live ??= document.body.appendChild(h('div.toasts', { role: 'status', 'aria-live': 'polite' }));
  const t = h('div.toast', { class: bad ? 'bad' : '' }, h('span', null, text), undo && btn(undo[0], () => { t.remove(); undo[1](); }, { kind: 'quiet' }));
  live.append(t);
  setTimeout(() => t.remove(), undo ? 8000 : bad ? 6000 : 3200);
}
/** Runs a click handler, shows what went wrong, and keeps the button from being pressed twice. */
export const act = (fn) => async (e) => { const b = e?.currentTarget; if (b?.dataset?.busy) return; if (b?.dataset) b.dataset.busy = '1'; try { await fn(e); } catch (x) { say(x.message, true); } finally { if (b?.dataset) delete b.dataset.busy; } };

export function dialog(title, body, { wide, done } = {}) {
  const close = () => d.close();
  const d = h('dialog.dialog', { class: wide ? 'wide' : '', 'aria-label': title, onclose: () => { d.remove(); done?.(); }, onclick: (e) => { if (e.target === d) close(); } },
    h('div.dialog-in', null, h('header', null, h('h2', null, title), btn('', close, { icon: 'x', name: 'Close', kind: 'quiet' })), body));
  document.body.append(d);
  d.showModal();
  return d;
}
export const ask = (title, text, yes, run, danger = true) => { const d = dialog(title, h('div.stack', null, h('p.second', null, text), h('div.actions', null, btn(yes, act(async () => { await run(); d.close(); }), { kind: danger ? 'danger' : 'primary' }), btn('Cancel', () => d.close())))); };
export function menu(at, items) {
  $('.menu')?.remove();
  const close = () => { m.remove(); removeEventListener('pointerdown', out, true); at.setAttribute('aria-expanded', 'false'); };
  const out = (e) => { if (!m.contains(e.target) && !at.contains(e.target)) close(); };
  const m = h('div.menu', { role: 'menu', onkeydown: (e) => { const b = [...m.querySelectorAll('button')]; const i = b.indexOf(document.activeElement); if (e.key === 'Escape') { e.stopPropagation(); close(); at.focus(); } if (e.key === 'ArrowDown') { e.preventDefault(); b[(i + 1) % b.length].focus(); } if (e.key === 'ArrowUp') { e.preventDefault(); b.at(i - 1).focus(); } } },
    items.filter(Boolean).map((x) => (x === '-' ? h('hr') : h('button', { type: 'button', role: 'menuitem', class: x.danger ? 'danger' : x.on ? 'on' : '', onclick: () => { close(); x.run(); } }, x.icon && icon(x.icon), h('span', null, x.label), x.note && h('small', null, x.note), x.on && icon('check')))));
  document.body.append(m);
  const r = at.getBoundingClientRect(), w = m.offsetWidth, hh = m.offsetHeight;
  m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
  m.style.top = `${r.bottom + 6 + hh > innerHeight ? Math.max(8, r.top - hh - 6) : r.bottom + 6}px`;
  at.setAttribute('aria-expanded', 'true');
  setTimeout(() => addEventListener('pointerdown', out, true));
  m.querySelector('button')?.focus();
}
export const field = (label, input, hint) => { const id = `f${Math.random().toString(36).slice(2, 8)}`; input.id = id; return h('div.field', null, h('label', { for: id }, label), input, hint && h('p.hint', null, hint)); };
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
