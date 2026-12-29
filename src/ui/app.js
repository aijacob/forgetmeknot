// The shell: sign in, navigation, the side panel and the command palette.
import { act, add, api, ask, btn, count, dialog, field, flower, get, h, icon, keep, menu, num, post, S, say, $ } from './core.js';
import { compose, inspectMemory, inspectName, memoryRow, VIEWS } from './views.js';

const app = $('#app');
const NAV = [['home', 'Home', 'home'], ['map', 'Map', 'map'], ['memories', 'Memories', 'notes'], ['ask', 'Ask', 'ask'], ['pages', 'Pages', 'pages'], ['documents', 'Documents', 'docs'], ['conversations', 'Conversations', 'talks'], ['tasks', 'Tasks', 'check'], ['review', 'Review', 'review', true], ['activity', 'Activity', 'log', true], ['settings', 'Settings', 'gear', true]];

try { const t = localStorage.getItem('fmk-theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* storage can be off */ }

// The token arrives in the part of the address that is never sent anywhere, and is taken out of it at once.
const given = /[#&]token=([^&]+)/.exec(location.hash);
if (given) { S.token = decodeURIComponent(given[1]); keep('fmk-token', S.token); history.replaceState(null, '', '/'); }

function gate(message) {
  const input = h('input', { type: 'password', autocomplete: 'off', placeholder: 'fmk_...', required: true });
  const enter = act(async (e) => { e.preventDefault(); S.token = input.value.trim(); keep('fmk-token', S.token); await start(); });
  app.replaceChildren(h('main.gate', null, h('form', { onsubmit: enter }, flower({ user: 3, agent: 1, repo: 1 }, 72), h('h1', null, 'Open your memory'), h('p.second', null, 'Run ', h('code', null, 'knot app'), ' in a terminal and use the link it prints. Or paste a token here.'), field('Token', input), message && h('p.bad', { role: 'alert' }, message), h('button.btn.primary', { type: 'submit' }, 'Open'))));
  input.focus();
}
addEventListener('fmk-gate', () => gate('That token is not valid any more.'));

let main, side, current, cleanup;
export const go = (path) => { if (location.hash === `#/${path}`) render(); else location.hash = `/${path}`; };
export const parts = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });

export function openSide(title, body) {
  const back = side.contains(document.activeElement) ? null : document.activeElement;
  side.replaceChildren(h('header', null, h('h2', null, title), btn('', closeSide, { icon: 'x', name: 'Close', kind: 'quiet' })), h('div.side-in', null, body));
  side.hidden = false;
  app.classList.add('with-side');
  side.scrollTop = 0;
  if (back) side.back = back;
}
export function closeSide() { side.hidden = true; app.classList.remove('with-side'); dispatchEvent(new Event('fmk-close')); if (side.back?.isConnected) side.back.focus({ preventScroll: true }); side.back = null; }

function shell() {
  const link = ([id, label, ic, admin]) => (admin && !S.admin ? null : h('a.nav-item', { href: `#/${id}`, 'data-id': id }, icon(ic, 17), h('span', null, label), id === 'review' && h('b.badge', { hidden: true })));
  main = h('main.main', { id: 'main', tabindex: '-1' });
  side = h('aside.side', { hidden: true, 'aria-label': 'Details' });
  app.className = '';
  app.replaceChildren(
    h('a.skip', { href: '#main', onclick: (e) => { e.preventDefault(); main.focus(); } }, 'Skip to content'),
    h('nav.nav', { 'aria-label': 'Main' },
      h('a.brand', { href: '#/home' }, h('img', { src: '/ui/icon.svg', alt: '', width: 26, height: 26 }), h('span', null, 'forgetmeknot')),
      h('button.bank', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => pickBank(e.currentTarget) }, h('span', null, S.bank), icon('down', 15)),
      h('button.find', { type: 'button', onclick: palette }, icon('search', 15), h('span', null, 'Search'), h('kbd', null, /Mac|iP/.test(navigator.platform) ? '⌘K' : 'Ctrl K')),
      h('div.nav-list', null, NAV.slice(0, 8).map(link)),
      h('div.nav-list.low', null, NAV.slice(8).map(link))),
    main, side,
    h('nav.tabs', { 'aria-label': 'Main' }, [NAV[0], NAV[2], NAV[3], NAV[1]].map(([id, label, ic]) => h('a', { href: `#/${id}`, 'data-id': id }, icon(ic, 21), h('span', null, label))), h('button', { type: 'button', 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [...NAV.slice(4).filter((n) => !n[3] || S.admin).map(([id, label, ic]) => ({ label, icon: ic, run: () => go(id) })), '-', { label: `Bank: ${S.bank}`, icon: 'bank', run: () => pickBank($('.tabs button')) }]) }, icon('more', 21), h('span', null, 'More'))));
}

function pickBank(at) {
  menu(at, [...S.banks.map((b) => ({ label: b.name, on: b.name === S.bank, run: () => { S.bank = b.name; keep('fmk-bank', b.name, true); closeSide(); shell(); go('home'); } })), S.admin && '-', S.admin && { label: 'New bank', icon: 'plus', run: newBank }]);
}
export function newBank() {
  const name = h('input', { required: true, maxlength: 100, placeholder: 'my-project' }), mission = h('input', { maxlength: 300, placeholder: 'What this memory is for' });
  const kind = h('select', null, h('option', { value: 'coding' }, 'A software project'), h('option', { value: 'personal' }, 'My own preferences'), h('option', { value: 'support' }, 'Customers and support'));
  const d = dialog('New bank', h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); await api('POST', '/v1/banks', { name: name.value.trim(), template: kind.value, ...(mission.value ? { mission: mission.value } : {}) }); S.bank = name.value.trim(); keep('fmk-bank', S.bank, true); d.close(); await load(); shell(); go('home'); }) }, field('Name', name), field('What it is for', mission), field('Start from', kind), h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Create bank'))));
  name.focus();
}

// ---- command palette ----
let opened = false;
function palette() {
  if (opened) return;
  opened = true;
  let run = 0, list = [], at = 0;
  const input = h('input.pal-in', { placeholder: 'Search memories, or type where to go', 'aria-label': 'Search', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'pal', autocomplete: 'off', spellcheck: 'false' });
  const out = h('div.pal-out', { id: 'pal', role: 'listbox' });
  const d = h('dialog.pal', { 'aria-label': 'Search', onclose: () => { d.remove(); opened = false; }, onclick: (e) => { if (e.target === d) d.close(); } }, h('div.pal-top', null, icon('search', 18), input), out);
  const pick = (i) => { const x = list[i]; if (!x) return; d.close(); x.run(); };
  const mark = () => { [...out.querySelectorAll('[role=option]')].forEach((el, i) => { el.setAttribute('aria-selected', i === at); if (i === at) el.scrollIntoView({ block: 'nearest' }); }); };
  const show = (groups) => { list = groups.flatMap((g) => g[1]); at = 0; let i = 0; out.replaceChildren(...groups.filter((g) => g[1].length).map(([t, items]) => h('section', null, h('h3', null, t), items.map((x) => { const k = i++; return h('div.pal-row', { role: 'option', onclick: () => pick(k), onpointermove: () => { if (at !== k) { at = k; mark(); } } }, x.el ?? [icon(x.icon), h('span', null, x.label)]); })))); mark(); };
  const update = async () => {
    const q = input.value.trim(), mine = ++run, f = q.toLowerCase();
    const places = NAV.filter((n) => (!n[3] || S.admin) && (!f || n[1].toLowerCase().includes(f))).map(([id, label, ic]) => ({ label, icon: ic, run: () => go(id) }));
    const doing = [{ label: 'Add a memory', icon: 'plus', run: compose }, { label: 'Add a task', icon: 'check', run: () => go('tasks') }, { label: 'Add documents', icon: 'upload', run: () => go('documents') }, S.admin && { label: 'New bank', icon: 'bank', run: newBank }, ...S.banks.filter((b) => b.name !== S.bank).map((b) => ({ label: `Go to ${b.name}`, icon: 'bank', run: () => { S.bank = b.name; keep('fmk-bank', b.name, true); shell(); go('home'); } }))].filter((x) => x && (!f || x.label.toLowerCase().includes(f)));
    if (!q) return show([['Go to', places], ['Do', doing]]);
    const asking = { label: `Ask: ${q}`, icon: 'ask', run: () => go(`ask/${encodeURIComponent(q)}`) };
    if (!out.children.length) show([['Do', [asking]], ['Go to', places]]);
    await new Promise((r) => setTimeout(r, 140));
    if (mine !== run) return;
    try { const r = await api('POST', '/recall', { query: q, limit: 7, deep: false }); if (mine === run) show([['Memories', r.memories.map((m) => ({ el: memoryRow(m, { flat: true }), run: () => inspectMemory(m.id) }))], ['Do', [asking, ...doing]], ['Go to', places]]); } catch (e) { if (mine === run) say(e.message, true); }
  };
  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(list.length - 1, at + 1); mark(); } if (e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, at - 1); mark(); } if (e.key === 'Enter') { e.preventDefault(); pick(at); } });
  document.body.append(d);
  d.showModal(); input.focus(); update();
}

// ---- drawing the current view ----
export async function render({ quiet } = {}) {
  let [view = 'home', ...rest] = parts();
  if (!VIEWS[view] || (NAV.find((n) => n[0] === view)?.[3] && !S.admin)) view = 'home';
  for (const a of app.querySelectorAll('[data-id]')) a.dataset.id === view ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  const token = (current = {});
  if (!quiet) { cleanup?.(); cleanup = null; closeSide(); }
  document.title = `${NAV.find((n) => n[0] === view)[1]}, ${S.bank}`;
  if (!S.bank) return main.replaceChildren(h('div.page', null, h('div.empty', null, flower({ user: 1 }, 48), h('h3', null, 'No memory yet'), h('p', null, 'Run knot init inside a project, or start an empty bank here.'), S.admin && btn('New bank', newBank, { kind: 'primary', icon: 'plus' }))));
  const page = h('div.page', { class: `v-${view}` });
  let off;
  try { off = await VIEWS[view](page, rest); } catch (e) { if (!S.token) return; page.replaceChildren(h('div.empty', null, h('h3', null, 'This did not load'), h('p', null, e.message), btn('Try again', () => render(), { icon: 'refresh' }))); }
  if (current !== token) { off?.(); return; }
  if (quiet) cleanup?.();
  const top = quiet ? main.scrollTop : 0;
  const quietNow = await get('/pause').catch(() => null);
  if (current !== token) { off?.(); return; }
  if (quietNow?.on) page.prepend(h('div.note', { role: 'status' }, h('p', null, h('b', null, 'Off the record'), `${quietNow.until ? ` until ${new Date(quietNow.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}. Nothing agents do here is saved.`), S.admin && btn('Save again', act(async () => { await post('/pause', { on: false }); say('Saving is back on'); render({ quiet: true }); }))));
  main.replaceChildren(page);
  main.scrollTop = top;
  cleanup = off;
  if (!quiet) document.activeElement?.closest?.('.nav, .tabs') || main.focus({ preventScroll: true });
}
export async function counts() { if (!S.admin || !S.bank) return; try { const r = await get('/review'); const b = $('.badge'); if (b) { b.textContent = num(r.total); b.hidden = !r.total; b.setAttribute('aria-label', count(r.total, 'item needs you', 'items need you')); } } catch { /* the badge is a nicety */ } }
export const refresh = async () => { await render({ quiet: true }); counts(); };

async function load() {
  S.banks = await api('GET', '/v1/banks');
  if (!S.banks.some((b) => b.name === S.bank)) S.bank = S.banks[0]?.name ?? null;
  S.admin = await api('GET', '/v1/audit?limit=1').then(() => true, () => false);
}
async function start() {
  if (!S.token) return gate();
  try { await load(); } catch (e) { return gate(e.status === 401 ? 'That token is not valid any more.' : e.message); }
  shell();
  await render();
  counts();
}
addEventListener('hashchange', () => render());
addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && S.token) { e.preventDefault(); palette(); }
  const typing = /^(?:INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || $('dialog[open]') || $('.menu');
  if (typing || e.metaKey || e.ctrlKey || e.altKey || !S.token) return;
  if (e.key === '/') { e.preventDefault(); palette(); }
  if (e.key === 'n') { e.preventDefault(); compose(); }
  if (e.key === 'Escape' && side && !side.hidden) closeSide();
  if ((e.key === 'j' || e.key === 'k')) { const rows = [...main.querySelectorAll('.mem')]; if (rows.length) { const i = rows.indexOf(document.activeElement); rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'j' ? 1 : -1)))].focus(); } }
});
// Agents write while you read. Look for changes every few seconds, but never redraw under your hands.
let seen;
setInterval(async () => {
  if (document.hidden || !S.token || !S.bank) return;
  try {
    const bank = S.bank, { version } = await get('');
    const key = `${bank}:${version}`;
    if (seen?.startsWith(`${bank}:`) && seen !== key && !$('dialog[open]') && !/^(?:INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && ['home', 'memories', 'review'].includes(parts()[0] ?? 'home') && side.hidden) await refresh();
    seen = key;
  } catch { /* try again next time */ }
}, 6000);

export { ask, add, inspectName };
start();
