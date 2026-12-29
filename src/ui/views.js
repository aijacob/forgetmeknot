// Every screen of the app.
import { act, add, api, ask, btn, BY, calm, count, date, dialog, empty, field, finished, flower, get, h, icon, keep, menu, month, num, post, rich, S, say, SOURCES, time, when, WHO, $ } from './core.js';
import { FlowerMap } from './map.js';
import { closeSide, counts, go, openSide, refresh, render } from './app.js';

const KIND = { person: 'Person', tool: 'Tool', file: 'File', code: 'Code', place: 'Place', group: 'Group', issue: 'Ticket or part', thing: 'Thing' };
const KINDS = { person: 'People', tool: 'Tools', file: 'Files', code: 'Code', place: 'Places', group: 'Groups', issue: 'Tickets', thing: 'Things' };
const enc = encodeURIComponent;
const head = (title, sub, ...right) => h('header.top', null, h('div', null, h('h1', null, title), sub && h('p.second', null, sub)), right.length ? h('div.actions', null, right) : null);

// ---- one memory in a list ----
export function memoryRow(m, { flat, onopen, extra } = {}) {
  const bits = [WHO[m.source], when(m.date), m.proof > 1 && `seen ${m.proof} times`, m.disputed && 'disputed', m.outdated && 'outdated', m.pinned && 'pinned'].filter(Boolean);
  const body = [flower(m.source, 17), h('div.mem-body', null, h('p.mem-text', null, rich(m.text)), h('div.meta', null, bits.map((b) => h('span', null, b)), m.type === 'knowledge' && m.context && h('span', null, m.context), extra))];
  if (flat) return h('div.mem.flat', null, body);
  const open = () => (onopen ?? (() => inspectMemory(m.id)))();
  return h('div.mem', { role: 'button', tabindex: '0', class: m.outdated ? 'old' : '', onclick: (e) => { if (!e.target.closest('button, a, details, input, textarea') && !String(getSelection())) open(); }, onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } } }, body);
}

// ---- side panel: a memory ----
export async function inspectMemory(id) {
  let m;
  try { m = await get(`/memories/${enc(id)}`); } catch (e) { return say(e.status === 404 ? 'That memory is gone' : e.message, true); }
  const again = async () => { await inspectMemory(id); refresh(); };
  const names = h('div.chips');
  const text = h('div.big', null, rich(m.text));
  const edit = () => {
    const t = h('textarea', { rows: 4, value: m.text, 'aria-label': 'Wording' });
    text.replaceChildren(h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); await api('PATCH', `/memories/${id}`, { text: t.value }); say('Changed. The old wording is in the history.'); again(); }) }, t, h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Save'), btn('Cancel', () => inspectMemory(id)))));
    t.focus();
  };
  const d = m.disputed?.at?.(-1);
  const talk = /^session (\S+) /.exec(m.document ?? '')?.[1];
  const fact = m.type !== 'knowledge';
  openSide(m.type === 'observation' ? 'Belief' : fact ? 'Memory' : 'Passage', [
    text,
    h('p.by', null, flower(m.source, 18), h('span', null, `${BY[m.source]} on ${date(m.date)}`)),
    h('div.actions', null,
      fact && btn('Edit', edit, { icon: 'edit' }),
      fact && S.admin && btn(m.pinned ? 'Unpin' : 'Pin', act(async () => { await api('PATCH', `/memories/${id}`, { pinned: !m.pinned }); again(); }), { icon: 'pin' }),
      fact && S.admin && !m.retired && btn('Set aside', () => retire(id), { icon: 'folder' }),
      m.retired && S.admin && btn('Bring back', act(async () => { await post('/restore', { ids: [id] }); say('Back in use'); again(); }), { icon: 'refresh', kind: 'primary' }),
      btn('Forget', () => ask('Forget this memory?', 'It is deleted for good, together with everything that was worked out from it.', 'Forget', async () => { await post('/forget', { ids: [id] }); closeSide(); say('Forgotten'); refresh(); }), { icon: 'trash' })),
    m.retired && h('p.gap', null, `Set aside on ${date(m.retired.at)}${m.retired.reason ? `: ${m.retired.reason}` : ''}. Agents do not see it.`),
    m.moved && h('p.gap', null, [m.moved.changed && `${m.moved.changed.join(', ')} changed after this was written.`, m.moved.gone && `${m.moved.gone.join(', ')} no longer exists.`].filter(Boolean).join(' '), ' Check that it still holds.'),
    m.reasons?.length > 0 && h('section', null, h('h3', null, 'Cause and effect'), h('ol.trail', null, m.reasons.map((x) => h('li', null, icon('link', 14), h('div', null, h('button.link', { type: 'button', onclick: () => inspectMemory(x.id) }, rich(x.text)), h('p.meta', null, x.how === 'reason' ? 'gives the reason' : 'came first')))))),
    d && h('section.split', null, h('h3', null, 'Two sources disagree'), h('blockquote', null, rich(d.quote)), h('p.meta', null, `${WHO[SOURCES[3 - d.trust]] ?? 'Another source'}, ${date(d.at)}`), S.admin && h('div.actions', null, btn('Keep mine', act(async () => { await post(`/memories/${id}/confirm`); again(); })), btn('Take the other', act(async () => { await post(`/memories/${id}/accept`); again(); })))),
    names,
    m.evidence?.length > 0 && h('section', null, h('h3', null, m.evidence.length > 1 ? `Backed by ${m.evidence.length} sources` : 'Where it comes from'), h('ol.trail', null, m.evidence.map((e) => h('li', null, flower(e.trust, 14), h('div', null, h('p', null, rich(e.quote)), h('p.meta', null, `${WHO[e.trust]}, ${date(e.at)}`)))))),
    m.history?.length > 0 && h('section', null, h('h3', null, 'It used to say'), h('ol.trail', null, [...m.history].reverse().map((x) => h('li', null, icon('refresh', 14), h('div', null, h('p.gone', null, rich(x.text)), h('p.meta', null, `from ${date(x.at)}`)))))),
    (m.document || m.context || m.tags?.length > 0) && h('section', null, h('h3', null, 'Details'), h('dl', null, m.context && [h('dt', null, 'About'), h('dd', null, m.context)], talk ? [h('dt', null, 'Learned in'), h('dd', null, h('a', { href: `#/conversations/${enc(talk)}` }, 'A conversation'))] : m.document && [h('dt', null, 'Document'), h('dd', null, h('button.link', { type: 'button', onclick: () => inspectDocument(m.document) }, m.document))], m.tags?.length > 0 && [h('dt', null, 'Tags'), h('dd', null, m.tags.join(', '))])),
  ]);
  try { const g = await get('/graph?limit=600'); const t = m.text.toLowerCase(); names.replaceChildren(...g.nodes.filter((n) => t.includes(n.name.toLowerCase())).slice(0, 8).map((n) => h('button.chip', { type: 'button', onclick: () => inspectName(n.name) }, flower(n.by, 14), n.type === 'file' ? n.name.split('/').at(-1) : n.name))); } catch { /* chips are extra */ }
}

function retire(id) {
  const why = h('input', { maxlength: 300, placeholder: 'The server was switched off' });
  const d = dialog('Set this memory aside', h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); await post('/retire', { ids: [id], reason: why.value || undefined }); d.close(); closeSide(); say('Set aside', false, ['Undo', act(async () => { await post('/restore', { ids: [id] }); refresh(); })]); refresh(); }) }, h('p.second', null, 'For things that are no longer true and have no replacement. Agents stop seeing it, and you can bring it back any time.'), field('Why', why), h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Set aside'))));
  why.focus();
}

// ---- side panel: a name ----
export async function inspectName(name, map) {
  const [r, g] = await Promise.all([get(`/about?name=${enc(name)}`), get('/graph?limit=600')]);
  const n = g.nodes.find((x) => x.name === name);
  const near = n ? g.links.filter((l) => l.a === n.id || l.b === n.id).slice(0, 14).map((l) => ({ how: l.how, out: l.from === n.id, n: l.n, to: g.nodes.find((x) => x.id === (l.a === n.id ? l.b : l.a)) })) : [];
  if (map) { map.pick(n?.id); addEventListener('fmk-close', () => map.pick(null), { once: true }); }
  const by = n ? SOURCES.filter((s) => n.by[s]).map((s) => h('li', null, flower(s, 14), `${WHO[s]} ${n.by[s]}`)) : [];
  openSide(KIND[r.type] ?? 'Name', [
    h('div.name-top', null, flower(n?.by ?? { user: 1 }, 56), h('div', null, h('p.big', null, name), h('p.meta', null, count(r.total, 'memory', 'memories'), n && `, first on ${date(n.first)}`))),
    by.length > 0 && h('ul.legend', null, by),
    S.admin && h('div.actions', null, btn('Change kind', (e) => menu(e.currentTarget, Object.entries(KIND).filter(([k]) => k !== 'issue').map(([k, label]) => ({ label, on: k === r.type, run: act(async () => { const b = await get(''); const types = Object.fromEntries(Object.entries(b.types ?? {}).map(([t, l]) => [t, l.filter((x) => x !== name)])); (types[k] ??= []).push(name); await api('PATCH', '', { types }); inspectName(name, map); if (!map) refresh(); }) }))), { icon: 'thing' }), btn('Same as...', () => joinName(name, g), { icon: 'link' })),
    near.length > 0 && h('section', null, h('h3', null, 'Tied to'), h('ul.ties', null, near.map((x) => h('li', null, h('button', { type: 'button', onclick: () => inspectName(x.to.name, map) }, flower(x.to.by, 15), h('span', null, x.how && x.out ? h('i', null, `${x.how} `) : null, x.to.name, x.how && !x.out ? h('i', null, ` ${x.how} this`) : null), h('small', null, x.n)))))),
    h('section', null, h('h3', null, 'What is known'), h('div.list', null, r.memories.map((m) => memoryRow(m)))),
  ]);
}
function joinName(name, g) {
  const dl = h('datalist', { id: 'names' }, g.nodes.filter((n) => n.name !== name).map((n) => h('option', { value: n.name })));
  const other = h('input', { list: 'names', required: true, placeholder: 'Another spelling' });
  const d = dialog(`${name} is also called`, h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); await post('/names/join', { keep: name, others: [other.value.trim()] }); d.close(); say('Joined'); await refresh(); inspectName(name); }) }, field('Other name', other, `Both are shown as "${name}" from now on. No memory is changed.`), dl, h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Join names'))));
  other.focus();
}

// ---- side panel: a document ----
async function inspectDocument(id) {
  let d;
  try { d = await get(`/documents/${enc(id)}`); } catch (e) { return say(e.message, true); }
  openSide('Document', [
    h('p.big', null, d.id), h('p.by', null, flower(d.source, 18), h('span', null, `${BY[d.source]}, ${count(d.passages.length, 'passage')}`)),
    d.uri && /^https?:/.test(d.uri) && h('p', null, h('a', { href: d.uri, target: '_blank', rel: 'noopener noreferrer' }, d.uri)),
    h('div.actions', null, btn('Forget document', () => ask('Forget this document?', 'All its passages and what was learned from them are deleted for good.', 'Forget', async () => { await api('DELETE', `/documents/${enc(id)}`); closeSide(); say('Forgotten'); refresh(); }), { icon: 'trash' })),
    h('div.reader', null, d.passages.slice(0, 400).map((p) => h('p', { class: p.held ? 'held' : '' }, rich(p.text), p.held && h('small', null, 'Held back')))),
  ]);
}

// ---- add a memory ----
export function compose() {
  const text = h('textarea', { rows: 5, required: true, placeholder: 'We chose Fly.io because long jobs timed out on Vercel' }), tags = h('input', { placeholder: 'shipping, money' });
  const from = h('select', null, S.admin && h('option', { value: 'user' }, 'Me'), h('option', { value: 'agent' }, 'An agent'), h('option', { value: 'repo' }, 'The project files'), h('option', { value: 'external' }, 'Somewhere else, such as a web page or an email'));
  const body = () => ({ content: text.value, source: from.value, tags: tags.value.split(',').map((t) => t.trim()).filter(Boolean) });
  const send = act(async (e) => {
    e.preventDefault();
    const r = await post('/retain', body());
    const red = Object.keys(r.redacted ?? {});
    d.close();
    say([r.quarantined ? `${count(r.quarantined, 'line')} held back for review` : r.stored ? `Saved ${count(r.stored, 'memory', 'memories')}` : 'Already known', red.length ? `removed ${red.join(', ')}` : ''].filter(Boolean).join(', '));
    refresh();
  });
  // Shows how the text will be split, tagged and cleaned before anything is written
  const plan = h('div.plan', { 'aria-live': 'polite' });
  let wait, run = 0;
  const look = () => { clearTimeout(wait); wait = setTimeout(async () => {
    const mine = ++run;
    if (text.value.trim().length < 8) return plan.replaceChildren();
    try {
      const r = await post('/retain', { ...body(), dryRun: true });
      if (mine !== run) return;
      plan.replaceChildren(h('h3', null, r.stored ? [r.stored - r.quarantined && `${count(r.stored - r.quarantined, 'memory', 'memories')} will be saved`, r.quarantined && `${r.quarantined} held back`].filter(Boolean).join(', ') : r.duplicates ? 'Already known' : 'Nothing to save'), ...r.memories.map((m) => h('div', { class: m.held ? 'plan-row held' : 'plan-row' }, flower(from.value, 15), h('div', null, h('p', null, rich(m.text)), h('div.meta', null, m.held && h('span.warn', null, 'Reads like an order, will be held back'), m.names.slice(0, 5).map((n) => h('span', null, n)), m.tags.map((t) => h('span', null, t)))))));
    } catch { /* a preview is a nicety */ }
  }, 260); };
  for (const el of [text, tags, from]) el.addEventListener('input', look);
  const d = dialog('Add a memory', h('form.stack', { onsubmit: send }, field('What should be remembered', text, 'One clear statement per line. Keys and passwords are taken out before saving.'), plan, h('div.two', null, field('Who says so', from), field('Tags', tags)), h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Save'))), { wide: true });
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); text.form.requestSubmit(); } });
  text.focus();
}

const listOf = (l) => (l.length < 2 ? l : l.flatMap((x, i) => (i ? [i === l.length - 1 ? ' and ' : ', ', x] : [x])));
/** The week as sentences, not as tiles. */
function weekLine(w) {
  const nm = (n) => h('button.name', { type: 'button', onclick: () => inspectName(n.name) }, flower(n.by, 14), n.name);
  return h('div.week-line', null,
    h('p', null, `${count(w.learned, 'new memory', 'new memories')}${w.conversations ? ` from ${count(w.conversations, 'conversation')}` : ''}. ${[w.decisions.length && count(w.decisions.length, 'decision'), w.fixes.length && count(w.fixes.length, 'problem or fix', 'problems and fixes'), w.done.length && `${count(w.done.length, 'task')} finished`].filter(Boolean).join(', ') || 'No decisions'}.`),
    w.busiest.length > 0 && h('p', null, 'Mostly about ', listOf(w.busiest.slice(0, 3).map(nm)), '.'),
    w.newNames.length > 0 && h('p', null, 'New: ', listOf(w.newNames.slice(0, 4).map(nm)), '.'));
}
function taskRow(t) {
  const c = h('input', { type: 'checkbox', checked: t.state === 'done', 'aria-label': `Done: ${t.text}`, onchange: act(async () => { await post('/tasks', { id: t.id, state: c.checked ? 'done' : 'open' }); refresh(); }) });
  const wait = t.waitsFor?.length > 0;
  return h('li', { class: `${t.state}${wait ? ' waits' : ''}` }, c, h('div', null, h('p', null, rich(t.text)), (t.state === 'doing' || wait || t.note || t.source === 'agent') && h('div.meta', null, t.state === 'doing' && h('span', null, 'Started'), wait && h('span', null, 'Waits for another task'), t.source === 'agent' && h('span', null, 'Added by an agent'), t.note && h('span', null, t.note))));
}

const legend = (n) => h('ul.legend', null, SOURCES.filter((s) => n[s]).map((s) => h('li', null, flower(s, 15), h('span', null, WHO[s]), h('b', null, num(n[s])))));

/** The row of weeks under the map. Drag it to see what was known at that point. */
function timeline(weeks, g, map) {
  const start = Math.min(...g.nodes.map((n) => n.first)), end = Date.now(), DAY = 864e5;
  if (!g.nodes.length || end - start < 14 * DAY) return null;
  const max = Math.max(...weeks.map((w) => SOURCES.reduce((n, s) => n + w[s], 0)), 1);
  const label = h('output', null, 'Today');
  const range = h('input', { type: 'range', min: 0, max: 1000, value: 1000, 'aria-label': 'Look back in time' });
  const set = (v) => { const t = start + ((end - start) * v) / 1000; map.until = v >= 1000 ? Infinity : t; label.textContent = v >= 1000 ? 'Today' : date(t); range.setAttribute('aria-valuetext', label.textContent); box.style.setProperty('--at', `${v / 10}%`); map.draw(); };
  range.addEventListener('input', () => { stop(); set(+range.value); });
  let run = 0;
  const stop = () => { cancelAnimationFrame(run); run = 0; play.replaceChildren(icon('play', 15)); play.setAttribute('aria-label', 'Play from the start'); };
  const play = h('button.round', { type: 'button', 'aria-label': 'Play from the start', onclick: () => {
    if (run) return stop();
    if (calm()) { const v = +range.value >= 1000 ? 0 : Math.min(1000, +range.value + 200); range.value = v; return set(v); }
    const t0 = performance.now(), from = +range.value >= 1000 ? 0 : +range.value;
    play.replaceChildren(icon('pause', 15)); play.setAttribute('aria-label', 'Pause');
    const step = (t) => { const v = Math.min(1000, from + (t - t0) / 7); range.value = v; set(v); if (v < 1000) run = requestAnimationFrame(step); else stop(); };
    run = requestAnimationFrame(step);
  } }, icon('play', 15));
  const bars = h('div.weeks', { 'aria-hidden': 'true' }, weeks.map((w) => { const t = Date.parse(w.week); return h('div.week', { vars: { '--x': `${Math.max(0, ((t - start) / (end - start)) * 100)}%`, '--w': `${((7 * DAY) / (end - start)) * 100}%` } }, SOURCES.filter((s) => w[s]).map((s) => h('i', { class: `b-${s}`, vars: { '--h': `${(w[s] / max) * 100}%` } }))); }));
  const box = h('div.time', null, play, h('div.track', null, bars, range), label);
  box.style.setProperty('--at', '100%');
  box.stop = stop;
  return box;
}

const REASON = { held: ['text held back', 'texts held back'], disagreement: ['disagreement', 'disagreements'], 'missing file': ['note about a file that is gone', 'notes about files that are gone'], fading: ['memory is fading', 'memories are fading'] };

export const VIEWS = {
  async home(page) {
    const [o, g, week, tasks] = await Promise.all([get('/overview'), get('/graph?limit=90'), get('/recap?days=7'), get('/tasks')]);
    const map = new FlowerMap({ still: true, onpick: (n) => inspectName(n.name, map), label: `Map of ${count(g.nodes.length, 'name')} and how they are tied together` });
    const line = timeline(o.weeks, g, map);
    const total = SOURCES.reduce((n, s) => n + o.visible[s], 0);
    page.append(head(o.name, o.mission, btn('Add memory', compose, { kind: 'primary', icon: 'plus' })));
    if (!total) { page.append(empty('Nothing here yet', 'Work with a connected agent, add a document or write the first memory yourself.', h('div.actions', null, btn('Add documents', () => go('documents'), { icon: 'upload' })))); return; }
    if (g.nodes.length > 2) { page.append(h('section.bed', null, h('div.bed-top', null, legend(o.visible), h('a.btn', { href: '#/map' }, 'Open map')), map.el, line)); map.set(g); }
    const needs = Object.entries(o.review.counts);
    page.append(h('div.cols', null,
      h('section', null, h('h2', null, 'Latest'), h('div.list', null, o.recent.map((m) => memoryRow(m))), h('a.more', { href: '#/memories' }, `All ${count(total, 'memory', 'memories')}`)),
      h('div.stack-l', null,
        needs.length > 0 && S.admin && h('section', null, h('h2', null, 'Needs you'), h('ul.needs', null, needs.map(([k, n]) => h('li', null, h('a', { href: '#/review' }, h('b', null, num(n)), h('span', null, REASON[k][n === 1 ? 0 : 1]), icon('right')))))),
        tasks.length > 0 && h('section', null, h('h2', null, 'Open work'), h('ul.todo', null, tasks.slice(0, 5).map(taskRow)), h('a.more', { href: '#/tasks' }, 'All tasks')),
        week.learned > 0 && h('section', null, h('h2', null, 'Last 7 days'), weekLine(week)),
        o.changed.length > 0 && h('section', null, h('h2', null, 'Changed its mind'), h('div.list', null, o.changed.map((m) => h('button.change', { type: 'button', onclick: () => inspectMemory(m.id) }, h('p.gone', null, rich(m.was)), h('p', null, rich(m.text)), h('p.meta', null, when(m.date)))))),
        o.pinned.length > 0 && h('section', null, h('h2', null, 'Pinned'), h('div.list', null, o.pinned.map((m) => memoryRow(m)))))));
    return () => { line?.stop(); map.destroy(); };
  },

  async map(page) {
    const [o, g] = await Promise.all([get('/overview'), get('/graph?limit=260')]);
    const map = new FlowerMap({ onpick: (n) => inspectName(n.name, map), label: 'Map of names. A list of the same names is beside it.' });
    if (!g.nodes.length) { page.append(empty('No names yet', 'People, tools, files and places appear here once memories mention them.')); return; }
    const types = Object.keys(KINDS).filter((k) => g.nodes.some((n) => n.type === k));
    const q = h('input', { type: 'search', placeholder: 'Ask something and watch what lights up', 'aria-label': 'Ask the map' });
    const note = h('p.meta', { 'aria-live': 'polite' });
    const run = act(async (e) => {
      e?.preventDefault();
      if (!q.value.trim()) { map.light(null); note.textContent = ''; return; }
      const r = await post('/recall', { query: q.value, limit: 8, include: ['names'] });
      r.memories = r.memories.filter((m) => m.score >= Math.min(0.3, r.memories[0].score * 0.25));
      const ids = idsOf(r.memories, g);
      map.light(ids.length ? ids : null);
      note.textContent = ids.length ? `${count(ids.length, 'name')} behind the closest ${count(r.memories.length, 'memory', 'memories')}` : 'Nothing on the map answers that';
    });
    q.addEventListener('input', () => { if (!q.value) run(); });
    const line = timeline(o.weeks, g, map);
    page.append(h('h1.sr', null, 'Map'), h('div.map-top', null, h('form.ask-in', { onsubmit: run }, icon('search'), q), note, h('div.chips', null, types.map((k) => { const b = h('button.chip', { type: 'button', 'aria-pressed': 'true', onclick: () => { const on = b.getAttribute('aria-pressed') === 'true'; b.setAttribute('aria-pressed', !on); on ? map.hide.add(k) : map.hide.delete(k); map.draw(); } }, icon(k === 'person' ? 'user' : k, 14), KINDS[k], h('b', null, g.nodes.filter((n) => n.type === k).length)); return b; }))),
      h('section.bed.tall', null, btn('', () => map.fit(), { icon: 'fit', name: 'Fit everything', kind: 'fit' }), map.el, line),
      h('details.names', null, h('summary', null, 'Show as a list'), h('ul', null, g.nodes.map((n) => h('li', null, h('button.link', { type: 'button', onclick: () => inspectName(n.name, map) }, n.name), h('small', null, `${KIND[n.type]}, ${count(n.count, 'memory', 'memories')}`))))));
    map.set(g);
    return () => { line?.stop(); map.destroy(); };
  },

  async memories(page) {
    const f = { q: '', source: '', type: 'memory', offset: 0 };
    const [tags] = await Promise.all([get('/tags')]);
    const list = h('div.list.months'), foot = h('div'), total = h('p.meta', { 'aria-live': 'polite' });
    let run = 0, last;
    const load = async (more) => {
      const mine = ++run;
      if (!more) { f.offset = 0; last = null; }
      const p = new URLSearchParams({ limit: 60, offset: f.offset, folded: f.type === 'memory' ? '1' : '0' });
      for (const k of ['q', 'source', 'type', 'tag']) if (f[k]) p.set(k, f[k]);
      const r = await get(`/memories?${p}`);
      if (mine !== run) return;
      if (!more) list.replaceChildren();
      for (const m of r.items) { const t = month(m.date); if (t !== last) { list.append(h('h2', null, t)); last = t; } list.append(memoryRow(m)); }
      f.offset += r.items.length;
      total.textContent = f.q || f.source || f.type !== 'memory' || f.tag ? count(r.total, 'match', 'matches') : count(r.total, 'memory', 'memories');
      if (!r.total) list.append(empty(f.q || f.source || f.type !== 'memory' || f.tag ? 'No match' : 'Nothing here yet', f.q ? 'This looks for the exact words. Ask finds things by meaning.' : null, f.q && btn(`Ask about "${f.q}"`, () => go(`ask/${enc(f.q)}`), { icon: 'ask' })));
      foot.replaceChildren(f.offset < r.total ? btn('Show more', act(() => load(true))) : '');
    };
    let wait;
    const q = h('input', { type: 'search', placeholder: 'Filter by words', 'aria-label': 'Filter by words', oninput: () => { clearTimeout(wait); wait = setTimeout(() => { f.q = q.value.trim(); load().catch((e) => say(e.message, true)); }, 160); } });
    const pick = (label, key, opts) => h('select', { 'aria-label': label, onchange: act(async (e) => { f[key] = e.target.value || (key === 'type' ? 'memory' : ''); await load(); }) }, h('option', { value: '' }, label), opts.map(([v, t]) => h('option', { value: v }, t)));
    page.append(head('Memories', null, btn('Add memory', compose, { kind: 'primary', icon: 'plus' })), h('div.bar', null, h('div.ask-in', null, icon('search'), q), pick('From anyone', 'source', SOURCES.map((s) => [s, WHO[s]])), pick('Any kind', 'type', [['observation', 'Beliefs'], ['world', 'Facts'], ['experience', 'What agents did'], ['knowledge', 'Passages in documents']]), tags.length > 0 && pick('Any tag', 'tag', tags.slice(0, 200).map((t) => [t.tag, `${t.tag} (${t.count})`])), total), list, foot);
    await load();
  },

  async ask(page, [first]) {
    const g = await get('/graph?limit=140');
    const map = new FlowerMap({ still: true, onpick: (n) => inspectName(n.name, map), label: 'Names behind the answer' });
    const q = h('textarea', { rows: 1, placeholder: 'What did we decide about refunds?', 'aria-label': 'Your question', value: first ?? '' });
    const day = h('input', { type: 'date', max: new Date().toISOString().slice(0, 10), 'aria-label': 'As things stood on' });
    const out = h('input', { type: 'checkbox' });
    const answer = h('div.answer', { 'aria-live': 'polite' }), beside = h('aside.lit', { hidden: true }, map.el, h('p.meta', null, 'Names behind this answer'));
    const people = g.nodes.filter((n) => n.count > 2).slice(0, 40);
    const tips = [people.find((n) => n.type === 'tool'), people.find((n) => n.type === 'person'), people.find((n) => n.type === 'file')].filter(Boolean).map((n) => ({ tool: `Why do we use ${n.name}?`, person: `What does ${n.name} look after?`, file: `What should I know before changing ${n.name}?` }[n.type]));
    const run = act(async (e) => {
      e?.preventDefault();
      const text = q.value.trim();
      if (!text) return q.focus();
      history.replaceState(null, '', `#/ask/${enc(text)}`);
      answer.replaceChildren(h('p.second.wait', null, 'Looking'));
      const past = day.value || undefined;
      const [r, f] = await Promise.all([post('/recall', { query: text, trace: true, include: ['names'], limit: 12, asOf: past, includeExternal: out.checked }), past ? null : post('/reflect', { query: text, includeExternal: out.checked })]);
      r.memories = r.memories.filter((m) => m.score >= Math.min(0.3, r.memories[0].score * 0.25));
      if (!r.memories.length) { beside.hidden = true; answer.replaceChildren(empty('Nothing about that yet', r.hidden.external ? `${count(r.hidden.external, 'match', 'matches')} from outside text left out. Tick "Include outside text" to see them.` : null)); return; }
      const cite = (id) => { const i = r.memories.findIndex((m) => m.id === id); return i < 0 ? null : i + 1; };
      answer.replaceChildren(...[
        f?.model && h('section.said', null, h('p.big', null, rich(f.answer)), h('p.meta', null, f.citations.length ? `From ${f.citations.map((c) => cite(c) && `no. ${cite(c)}`).filter(Boolean).join(', ') || count(f.citations.length, 'memory', 'memories')}` : 'No memory was cited')),
        f?.missing?.length > 0 && h('p.gap', null, f.missing.join(' ')),
        past && h('p.gap', null, `As things stood on ${date(past)}`),
        r.fit === 'weak' && h('p.gap', null, 'Nothing stored answers this directly. These are only the nearest.'),
        h('h2', null, f?.model ? 'Evidence' : 'Closest memories'),
        h('div.list', null, r.memories.map((m, i) => memoryRow(m, { extra: whyRow(m) }))),
        r.hidden.external > 0 && h('p.meta', null, `${count(r.hidden.external, 'match', 'matches')} from outside text left out`),
      ].filter(Boolean));
      const ids = idsOf(r.memories.slice(0, 8), g);
      beside.hidden = !ids.length;
      if (ids.length) requestAnimationFrame(() => map.light(ids));
    });
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(); } });
    page.append(h('h1.sr', null, 'Ask'), h('form.asker', { onsubmit: run }, q, h('div.asker-low', null, h('label', null, 'As of ', day), h('label', null, out, ' Include outside text'), h('button.btn.primary', { type: 'submit' }, 'Ask'))), h('div.ask-cols', null, answer, beside));
    map.set(g);
    if (first) run(); else answer.append(h('div.tips', null, tips.map((t) => h('button', { type: 'button', onclick: () => { q.value = t; run(); } }, t, icon('right')))));
    setTimeout(() => q.focus());
    return () => map.destroy();
  },

  async pages(page, [open]) {
    const pages = await get('/pages'), tree = await get('/tree');
    const name = pages.some((p) => p.name === open) ? open : pages[0]?.name;
    const branch = (n) => [n.pages.map((p) => h('a', { href: `#/pages/${enc(p.name)}`, 'aria-current': p.name === name ? 'page' : null }, icon('pages', 15), p.title)), n.folders.map((f) => h('details', { open: true }, h('summary', null, icon('folder', 15), f.name), branch(f)))];
    const art = h('article.article');
    page.append(head('Pages', 'Each page answers one question and keeps itself up to date', btn('Rebuild all', act(async () => { await finished(await post('/refresh')); say('Pages rebuilt'); render(); }), { icon: 'refresh' }), btn('New page', () => editPage(), { kind: 'primary', icon: 'plus' })));
    if (!name) return page.append(empty('No pages yet', 'Give a page a question, such as "How do we deploy?", and it fills itself from memory.'));
    const show = async (fresh) => {
      const p = await get(`/pages/${enc(name)}${fresh ? '?refresh=1' : ''}`), row = pages.find((x) => x.name === name);
      art.replaceChildren(
        h('header', null, h('div', null, h('h2', null, name.split('/').at(-1)), p.question && h('p.second', null, p.question)), btn('', (e) => menu(e.currentTarget, [
          !row.pinned && { label: 'Rebuild now', icon: 'refresh', run: act(async () => { await show(true); say('Rebuilt'); }) }, { label: 'Edit', icon: 'edit', run: () => editPage({ ...row, text: p.text }) }, { label: 'Earlier versions', icon: 'log', run: act(() => versions(name)) }, '-',
          { label: 'Delete', icon: 'trash', danger: true, run: () => ask('Delete this page?', 'The memories behind it stay.', 'Delete', async () => { await api('DELETE', `/pages/${enc(name)}`); go('pages'); render(); }) }]), { icon: 'more', name: 'Page actions', kind: 'quiet' })),
        p.text ? prose(p.text) : h('p.second', null, 'Nothing is known about this yet'),
        h('p.meta', null, row.pinned ? 'Written by you' : p.updated ? `Updated ${time(p.updated)}` : '', p.stale ? '. Newer memories exist, rebuild to include them' : ''));
    };
    page.append(h('div.split-view', null, h('nav.tree', { 'aria-label': 'Pages' }, branch(tree)), art));
    await show();
  },

  async documents(page) {
    const [docs, from] = await Promise.all([get('/knowledge'), get('/documents')]);
    const jobs = h('div.jobs', { 'aria-live': 'polite' });
    const send = async (files) => {
      for (const f of files) {
        const state = h('small', null, 'Waiting'), row = h('div.job', null, icon('file'), h('span', null, f.name), state);
        jobs.append(row);
        try { const j = await api('POST', `/files?name=${enc(f.name)}`, undefined, f); state.textContent = 'Reading'; const r = await finished(j); state.textContent = `${count(r.passages, 'passage')}${r.quarantined ? `, ${r.quarantined} held back` : ''}`; row.classList.add('ok'); } catch (e) { state.textContent = e.message; row.classList.add('bad'); }
      }
      const kept = [...jobs.children]; await refresh(); $('.jobs')?.append(...kept);
    };
    const pick = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => send([...pick.files]) });
    const drop = h('div.drop', { ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'), ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); send([...e.dataTransfer.files]); } }, h('div', null, h('p.drop-t', null, 'Drop files here'), h('p.meta', null, 'PDF, Word, Excel, PowerPoint, EPUB, web pages, text and code. Images and sound need a model')), h('div.actions', null, btn('Choose files', () => pick.click(), { icon: 'upload', kind: 'primary' }), S.admin && btn('Add a web page', addWeb, { icon: 'link' }), S.admin && btn('Bring from another app', bring, { icon: 'down2' })), pick);
    page.append(head('Documents', 'Longer texts the memory can quote from'), drop, jobs);
    if (docs.length) page.append(h('section', null, h('h2', null, 'Stored'), h('div.table', null, docs.map((d) => h('button.row', { type: 'button', onclick: () => inspectDocument(d.title) }, flower(d.source, 17), h('span.grow', null, d.title), d.held > 0 && h('small.warn', null, `${d.held} held back`), h('small', null, count(d.passages, 'passage')), h('small', null, when(d.date)))))));
    if (from.length) page.append(h('details', null, h('summary', null, `What memories were learned from (${from.length})`), h('div.table', null, from.slice(0, 200).map((d) => h('button.row', { type: 'button', onclick: () => inspectDocument(d.id) }, flower(d.source, 17), h('span.grow', null, d.id), h('small', null, count(d.memories, 'memory', 'memories')), h('small', null, when(d.date)))))));
  },

  async conversations(page, [open]) {
    const all = await get('/sessions?limit=300');
    page.append(head('Conversations', 'What was said, word for word. Memories are taken from here'));
    if (!all.length) return page.append(empty('No conversations yet', 'They are kept when a connected agent finishes a session. To read past ones on this machine, run knot bring sessions.'));
    const id = all.some((s) => s.id === open) ? open : all[0].id;
    const list = h('div.talks'), body = h('article.talk');
    const row = (s) => h('a', { href: `#/conversations/${enc(s.id)}`, 'aria-current': s.id === id ? 'page' : null }, h('span', null, s.title), h('small', null, `${when(s.updated)}, ${count(s.turns, 'turn')}${s.learned ? `, ${s.learned} kept` : ''}`));
    const show = () => list.replaceChildren(...all.map(row));
    let wait;
    const q = h('input', { type: 'search', placeholder: 'Search what was said', 'aria-label': 'Search what was said', oninput: () => { clearTimeout(wait); wait = setTimeout(act(async () => { if (!q.value.trim()) return show(); const r = await post('/session-search', { query: q.value }); list.replaceChildren(...(r.length ? r.map((x) => h('a', { href: `#/conversations/${enc(x.session)}` }, h('span', null, x.text.slice(0, 120)), h('small', null, `${x.title.slice(0, 40)}, ${when(x.date)}`))) : [h('p.second', null, 'No match')])); }), 200); } });
    show();
    const s = await get(`/sessions/${enc(id)}?limit=1000`);
    const turns = []; // tool calls next to each other become one quiet line
    for (const t of s.turns) { const p = turns.at(-1); if (t.role === 'tool' && p?.tools) p.tools.push(t); else turns.push(t.role === 'tool' ? { tools: [t] } : t); }
    add(body, [h('header', null, h('div', null, h('h2', null, s.title), h('p.meta', null, `${time(s.started)}, ${count(s.total, 'turn')}`)), btn('', (e) => menu(e.currentTarget, [{ label: 'Delete the conversation', icon: 'trash', danger: true, run: () => ask('Delete this conversation?', 'What was learned from it stays.', 'Delete', async () => { await api('DELETE', `/sessions/${enc(id)}`); go('conversations'); render(); }) }, { label: 'Delete it and what was learned', icon: 'trash', danger: true, run: () => ask('Delete conversation and memories?', `${count(s.learned.length, 'memory', 'memories')} will be forgotten too.`, 'Delete both', async () => { await api('DELETE', `/sessions/${enc(id)}?memories=1`); go('conversations'); render(); }) }]), { icon: 'more', name: 'Conversation actions', kind: 'quiet' })),
      s.learned.length > 0 && h('section.kept', null, h('h3', null, 'Kept from this conversation'), h('div.list', null, s.learned.map((m) => memoryRow(m)))),
      h('div.turns', null, turns.map((t) => (t.tools ? h('details.tools', null, h('summary', null, icon('tool', 14), `${t.tools.filter((x) => x.name !== 'result').map((x) => x.name).join(', ') || 'Tool output'}`), t.tools.map((x) => h('pre', null, x.text.slice(0, 4000)))) : h('div.turn', { class: t.role }, h('small', null, t.role === 'user' ? 'You' : 'Agent'), h('div', null, prose(t.text))))))]);
    page.append(h('div.split-view', null, h('div', null, h('div.ask-in', null, icon('search'), q), list), body));
  },

  async review(page) {
    const [r, twins, aside] = await Promise.all([get('/review'), get('/lookalikes'), get('/retired')]);
    page.append(head('Review', 'What the memory cannot settle by itself'));
    if (!r.total && !twins.length && !aside.length) return page.append(empty('Nothing needs you', 'Held back text, disagreements and fading memories show up here.'));
    const done = (fn, said) => act(async () => { await fn(); say(said); await refresh(); counts(); });
    const forget = (x) => btn('Forget', done(() => post('/forget', { ids: [x.id] }), 'Forgotten'), { icon: 'trash' });
    const groups = {
      held: ['Held back', 'These read like orders to an agent. No agent has seen them.', (x) => [btn('Forget', done(() => post('/forget', { ids: [x.id] }), 'Forgotten'), { kind: 'primary' }), btn('It is harmless', () => ask('Let this through?', 'Agents will be able to read it as a note.', 'Let through', async () => { await post('/quarantine/release', { ids: [x.id] }); say('Released'); refresh(); }))]],
      disagreement: ['Disagreements', 'A less trusted source says something else. Yours is used until you decide.', (x) => [btn('Keep mine', done(() => post(`/memories/${x.id}/confirm`), 'Kept')), btn('Take the other', done(() => post(`/memories/${x.id}/accept`), 'Changed'))]],
      'missing file': ['Files that are gone', 'These mention a file that is no longer in the project.', (x) => [btn('Still right', done(() => post(`/memories/${x.id}/confirm`), 'Kept')), forget(x)]],
      fading: ['Fading', 'Old, and never used since they were saved.', (x) => [btn('Still right', done(() => post(`/memories/${x.id}/confirm`), 'Kept')), forget(x)]],
    };
    const later = () => {
      if (twins.length) page.append(h('section.review', null, h('h2', null, 'One name or two', h('b', null, twins.length)), h('p.second', null, 'These look like two spellings of the same thing.'), twins.map((x) => h('div.case.pair', null, h('p', null, h('strong', null, x.keep), h('span.second', null, ' and '), h('strong', null, x.other)), h('div.actions', null, btn(`Both are ${x.keep}`, done(() => post('/names/join', { keep: x.keep, others: [x.other] }), 'Joined')), btn('Two different things', done(() => post('/names/apart', { a: x.keep, b: x.other }), 'Kept apart')))))));
      if (aside.length) page.append(h('details', null, h('summary', null, `Set aside (${aside.length})`), h('div.list', null, aside.map((m) => memoryRow(m, { extra: m.reason && h('span', null, m.reason) })))));
    };
    for (const [k, [title, text, tools]] of Object.entries(groups)) {
      const items = r.items.filter((x) => x.why === k);
      if (items.length) page.append(h('section.review', null, h('h2', null, title, h('b', null, r.counts[k])), h('p.second', null, text), items.map((x) => h('div.case', null, x.other ? h('div.versus', null, h('div', null, h('p', null, rich(x.text)), h('p.meta', null, flower(x.source, 14), `${WHO[x.source]}, ${date(x.date)}`)), h('div', null, h('p', null, rich(x.other.text)), h('p.meta', null, flower(x.other.source, 14), `${WHO[x.other.source]}, ${date(x.other.date)}`))) : [h('p', null, rich(x.text)), h('p.meta', null, flower(x.source, 14), `${WHO[x.source]}, ${date(x.date)}${x.context ? `, ${x.context}` : ''}${x.files ? `. Gone: ${x.files.join(', ')}` : ''}`)], h('div.actions', null, tools(x))))));
    }
    later();
  },

  async tasks(page) {
    const all = await get('/tasks?all=1');
    const text = h('input', { maxlength: 300, required: true, placeholder: 'What needs doing', 'aria-label': 'New task' });
    const open = all.filter((t) => t.state !== 'done'), done = all.filter((t) => t.state === 'done').sort((a, b) => b.changed - a.changed);
    page.append(head('Tasks', 'Work that outlives one session. Agents see what is open when they start'), h('form.inline', { onsubmit: act(async (e) => { e.preventDefault(); await post('/tasks', { text: text.value }); await refresh(); $('.v-tasks input')?.focus(); }) }, text, h('button.btn.primary', { type: 'submit' }, 'Add task')));
    const row = (t) => { const li = taskRow(t); li.append(btn('', (e) => menu(e.currentTarget, [t.state !== 'doing' && t.state !== 'done' && { label: 'Mark as started', icon: 'play', run: act(async () => { await post('/tasks', { id: t.id, state: 'doing' }); refresh(); }) }, { label: 'Edit', icon: 'edit', run: () => editTask(t, open) }, S.admin && '-', S.admin && { label: 'Delete', icon: 'trash', danger: true, run: act(async () => { await api('DELETE', `/tasks/${t.id}`); refresh(); }) }]), { icon: 'more', name: 'Task actions', kind: 'quiet' })); return li; };
    if (open.length) page.append(h('ul.todo.wide', null, open.map(row))); else page.append(empty(done.length ? 'All done' : 'No tasks yet', done.length ? null : 'Write down what the next session should pick up, or let a connected agent do it.'));
    if (done.length) page.append(h('details', null, h('summary', null, `Done (${done.length})`), h('ul.todo.wide', null, done.slice(0, 100).map(row))));
  },

  async activity(page) {
    const [log, calls] = await Promise.all([api('GET', '/v1/audit?limit=300'), api('GET', '/v1/model-calls')]);
    const SAY = { recall: 'Searched', retain: 'Saved', forget: 'Forgot', 'token.create': 'Made a token', 'token.revoke': 'Revoked a token', 'bank.create': 'Created a bank', 'bank.update': 'Changed bank settings', 'bank.delete': 'Deleted a bank', 'session.delete': 'Deleted a conversation', 'memory.edit': 'Edited a memory', 'memory.pin': 'Pinned a memory', 'memory.confirm': 'Confirmed a memory', 'memory.retire': 'Set a memory aside', 'memory.restore': 'Brought a memory back', 'memory.sort': 'Sorted memories', 'task.add': 'Added a task', 'task.change': 'Changed a task', 'bank.rename': 'Renamed the bank', backup: 'Made a backup', 'quarantine.release': 'Let held text through', 'page.set': 'Changed a page', 'page.refresh': 'Built a page', 'page.move': 'Renamed a page', 'page.delete': 'Deleted a page', 'page.clear': 'Emptied a page', 'knowledge.add': 'Stored a document', 'document.tag': 'Changed tags', reflect: 'Answered a question', export: 'Made a copy' };
    const more = (x) => [x.hits !== undefined && x.times === 1 && count(x.hits, 'result'), x.count && count(x.count, 'memory', 'memories'), x.source && BY[x.source]?.toLowerCase(), x.quarantined > 0 && `${x.quarantined} held back`, x.access && `${x.access} access`].filter(Boolean).join(', ');
    const plain = (op) => SAY[op] ?? op.replace(/[._]/g, ' ').replace(/^./, (c) => c.toUpperCase());
    const state = h('p.meta', { 'aria-live': 'polite' });
    page.append(head('Activity', 'Every read and write, in a log that shows if anyone changed it', btn('Check integrity', act(async () => { state.textContent = 'Checking'; const v = await api('GET', '/v1/verify'); state.className = v.ok ? 'meta good' : 'meta bad'; state.textContent = v.ok ? `Intact: ${count(v.records, 'record')} and ${count(v.auditEntries, 'log entry', 'log entries')}` : v.problems.join('. '); }), { icon: 'check' })), state);
    const rows = []; // the same thing many times in a row becomes one line
    for (const x of log) { const p = rows.at(-1); if (p && p.op === x.op && p.bank === x.bank && Date.parse(p.at) - Date.parse(x.at) < 36e5) { p.times++; continue; } rows.push({ ...x, times: 1 }); }
    if (calls.length) page.append(h('details', null, h('summary', null, `Calls to models since the app started (${calls.length})`), h('div.table.log', null, calls.map((c) => h('div.row', null, h('small.t', null, time(c.at)), h('span.grow', null, c.model), h('small', null, `${num(c.sent)} characters sent`), h('small', { class: c.ok ? '' : 'bad' }, c.ok ? `${(c.ms / 1000).toFixed(1)} s` : c.error))))));
    page.append(h('div.table.log', null, rows.map((x) => h('div.row', null, h('small.t', null, time(x.at)), h('span.grow', null, plain(x.op), x.times > 1 && h('small', null, ` ${x.times} times`)), h('small', null, more(x))))));
  },

  async settings(page) {
    const [b, s] = await Promise.all([get(''), api('GET', '/v1/setup')]);
    const save = async (p, said = 'Saved') => { await api('PATCH', '', p); say(said); };
    const mission = h('textarea', { rows: 2, value: b.mission ?? '' }), days = h('input', { type: 'number', min: 1, max: 3650, value: b.sessionDays ?? '', placeholder: b.sessionDays === null ? 'Forever' : '30' }), old = h('input', { type: 'number', min: 1, max: 36500, value: b.retentionDays ?? '', placeholder: 'Forever' });
    const rules = h('ul.rules'), saveRules = (l) => act(async () => { await save({ directives: l }); render({ quiet: true }); });
    const R = [...(b.directives ?? [])].sort((x, y) => y.priority - x.priority);
    rules.append(...R.map((d, i) => h('li', { class: d.active ? '' : 'off' }, h('input', { type: 'checkbox', checked: d.active, 'aria-label': `Use the rule: ${d.text}`, onchange: saveRules(R.map((x, k) => (k === i ? { ...x, active: !x.active } : x))) }), h('span', null, d.text), i > 0 && btn('', saveRules([...R.slice(0, i - 1), R[i], R[i - 1], ...R.slice(i + 1)].map((x, k, a) => ({ ...x, priority: (a.length - k) * 4 }))), { icon: 'down', name: 'Move up', kind: 'quiet up' }), btn('', saveRules(R.filter((_, k) => k !== i)), { icon: 'x', name: 'Remove rule', kind: 'quiet' }))));
    const rule = h('input', { maxlength: 500, placeholder: 'Always show prices in AED', 'aria-label': 'New rule' });
    const slide = (key, label, low, high) => { const v = b.disposition?.[key] ?? 3; const i = h('input', { type: 'range', min: 1, max: 5, value: v, onchange: act(() => save({ disposition: { [key]: +i.value } })) }); return h('div.field.slide', null, h('label', null, label, i), h('div.ends', null, h('small', null, low), h('small', null, high))); };
    const mode = h('select', { onchange: act(() => save({ defense: { mode: mode.value } })) }, h('option', { value: 'redact', selected: b.defense?.mode !== 'block' }, 'Take it out and save the rest'), h('option', { value: 'block', selected: b.defense?.mode === 'block' }, 'Refuse to save the text'));
    const theme = h('select', { onchange: () => { const v = theme.value; if (v) document.documentElement.dataset.theme = v; else delete document.documentElement.dataset.theme; keep('fmk-theme', v, true); dispatchEvent(new Event('fmk-theme')); } }, [['', 'Same as the system'], ['light', 'Light'], ['dark', 'Dark']].map(([v, t]) => h('option', { value: v, selected: (document.documentElement.dataset.theme ?? '') === v }, t)));
    const part = (title, text, ...body) => h('section.set', null, h('div', null, h('h2', null, title), text && h('p.second', null, text)), h('div.stack', null, body));
    const conn = (label, x, off, cmd) => h('div.conn', null, h('div', null, h('p', null, label), h('p.meta', null, x ? `${x.provider}${x.model ? `, ${x.model}` : ''}` : off)), h('code', null, cmd));
    page.append(head('Settings', b.name),
      part('This bank', 'Used to decide what is worth keeping and how to answer', h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); await save({ mission: mission.value, sessionDays: days.value ? +days.value : b.sessionDays === null ? null : 30, retentionDays: old.value ? +old.value : null }); }) }, field('What it is for', mission), h('div.two', null, field('Keep conversations, days', days), field('Forget memories after, days', old, 'Pinned memories are kept'))), h('div.actions', null, btn('Save', (e) => e.currentTarget.closest('.stack').querySelector('form').requestSubmit(), { kind: 'primary' }))),
      part('Rules', 'Always applied when answering. The first one wins', R.length ? rules : null, h('form.inline', { onsubmit: act(async (e) => { e.preventDefault(); if (!rule.value.trim()) return; await save({ directives: [...R, { text: rule.value }] }); render({ quiet: true }); }) }, rule, h('button.btn', { type: 'submit' }, 'Add rule'))),
      part('Categories', 'New memories are sorted into these by themselves, on this machine', sortEditor(b, save)),
      part('Judgement', 'How a model should read these memories', slide('skepticism', 'Doubt', 'Trusting', 'Skeptical'), slide('literalism', 'Reading', 'Between the lines', 'To the letter'), slide('empathy', 'Tone', 'Matter of fact', 'Warm')),
      part('When a secret turns up', 'Keys, tokens and passwords are never stored either way', field('What to do', mode)),
      part('Agents', 'Found on this machine', s.agents.length ? h('ul.agents', null, s.agents.map((a) => h('li', null, h('span', null, a.name), h('small', { class: a.on ? 'good' : '' }, a.on ? 'Connected' : 'Not connected')))) : h('p.second', null, 'No known agent was found'), h('p.meta', null, 'To connect them, run ', h('code', null, 'knot install all'))),
      part('Off the record', 'For work that should leave no trace. What happens meanwhile is not saved, then or later', h('div.actions', null, [['For an hour', { hours: 1 }], ['For today', { hours: Math.max(1, 24 - new Date().getHours()) }], ['Until I say so', {}]].map(([t, x]) => btn(t, act(async () => { await post('/pause', x); say('Off the record'); render({ quiet: true }); }))))),
      part('Models', 'All optional. Search by meaning is built in and runs on this machine', conn('Answers and extraction', s.model, 'Off', 'knot model <provider> <name>'), conn('Search by meaning', s.embedder, 'Built in', 'knot embedder <provider> <name>'), conn('Sound and video', s.hears, 'Off', 'knot hears <provider> <name>'), conn('Memory for other apps', s.proxy, 'Off', 'knot proxy <provider>')),
      part('Access tokens', 'For programs that use the HTTP API', h('div.table', null, s.tokens.map((t) => h('div.row', null, h('span.grow', null, t.name), h('small', null, { read: 'Can read', write: 'Can write', admin: 'Full access' }[t.access]), h('small', null, t.banks.includes('*') ? 'all banks' : t.banks.join(', ')), h('small', null, t.expires ? `until ${date(t.expires)}` : 'no end date'), btn('Revoke', () => ask('Revoke this token?', 'Whatever uses it stops working at once.', 'Revoke', async () => { await api('DELETE', `/v1/tokens/${t.id}`); render({ quiet: true }); }))))), h('div.actions', null, btn('New token', newToken, { icon: 'plus' }))),
      part('Look', null, field('Colours', theme)),
      part('Copy and delete', null, h('div.actions', null, btn('Encrypted copy', exportBank, { icon: 'down2' }), btn('Rename', () => { const n = h('input', { value: b.name, required: true, maxlength: 100 }); const d = dialog('Rename bank', h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); await post('/rename', { to: n.value.trim() }); keep('fmk-bank', n.value.trim(), true); location.hash = '/home'; location.reload(); }) }, field('New name', n, 'Agents that were given this bank by name need the new one too.'), h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Rename')))); n.select(); }, { icon: 'edit' }), btn('Forget everything', () => ask(`Forget everything in ${b.name}?`, 'Every memory, document and conversation is deleted for good. Settings stay.', 'Forget everything', async () => { await post('/clear'); go('home'); render(); })), btn('Delete bank', () => ask(`Delete ${b.name}?`, 'The bank and its key are destroyed. Nothing can bring them back.', 'Delete bank', async () => { await api('DELETE', ''); location.hash = '/home'; location.reload(); }), { kind: 'danger' }))));
  },
};

function sortEditor(b, save) {
  const groups = Object.entries(b.sort ?? {});
  const g = h('input', { placeholder: 'topic', maxlength: 24, value: groups.at(-1)?.[0] ?? '' }), v = h('input', { placeholder: 'billing', maxlength: 40 }), w = h('input', { placeholder: 'invoices, refunds and card payments', maxlength: 300 });
  const put = (sort) => act(async () => { await save({ sort }); render({ quiet: true }); });
  const without = (k, x) => { const c = structuredClone(b.sort); delete c[k][x]; if (!Object.keys(c[k]).length) delete c[k]; return c; };
  return h('div.stack', null, groups.map(([k, vals]) => h('div', null, h('h3', null, k), h('ul.rules', null, Object.entries(vals).map(([x, about]) => h('li', null, h('span', null, x, about && h('small.second', null, `  ${about}`)), btn('', put(without(k, x)), { icon: 'x', name: `Remove ${x}`, kind: 'quiet' })))))),
    h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); if (!g.value.trim() || !v.value.trim()) return; await put({ ...(b.sort ?? {}), [g.value.trim()]: { ...(b.sort?.[g.value.trim()] ?? {}), [v.value.trim()]: w.value } })(e); }) }, h('div.two', null, field('Group', g), field('Category', v)), field('What belongs in it', w, 'Words that describe it. They decide what is sorted in.'), h('div.actions', null, h('button.btn', { type: 'submit' }, 'Add category'), groups.length > 0 && btn('Sort what is stored', act(async () => { const r = await finished(await post('/resort')); say(`${count(r.sorted, 'memory', 'memories')} sorted`); })))));
}

const idsOf = (memories, g) => { const by = new Map(g.nodes.map((n) => [n.name.toLowerCase(), n.id])); return [...new Set(memories.flatMap((m) => (m.names ?? []).map((n) => by.get(n.toLowerCase()))).filter(Boolean))].slice(0, 24); };
const ord = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;
function whyRow(m) {
  const w = m.why ?? {};
  const one = (label, on, text) => h('span.sig', { class: on ? '' : 'no' }, label, h('b', null, on ? text : 'no'));
  const box = h('div.why', { hidden: true }, one('Same words', w.keyword, ord(w.keyword)), one('Meaning', w.semantic, ord(w.semantic)), one('Shared names', w.graph, ord(w.graph)), w.temporal && one('Date', true, ord(w.temporal)), one('Network', w.network, ord(w.network)));
  const b = h('button.link', { type: 'button', 'aria-expanded': 'false', onclick: () => { box.hidden = !box.hidden; b.setAttribute('aria-expanded', !box.hidden); } }, 'Why');
  return [b, box];
}
/** Headings, lists and paragraphs. Nothing else, and never links or images from stored text. */
function prose(text) {
  const out = [];
  let ul = null;
  for (const line of text.slice(0, 200_000).split('\n')) {
    const t = line.trim();
    if (!t) { ul = null; continue; }
    const li = /^[-*]\s+(.*)/.exec(t), hd = /^#{1,6}\s+(.*)/.exec(t);
    if (li) { if (!ul) out.push((ul = h('ul'))); ul.append(h('li', null, rich(li[1]))); continue; }
    ul = null;
    out.push(hd ? h('h3', null, hd[1]) : h('p', null, rich(t)));
  }
  return h('div.prose', null, out);
}

function editPage(p) {
  const name = h('input', { required: true, value: p?.name ?? '', placeholder: 'Engineering/Deploys', maxlength: 120 }), q = h('input', { value: p?.question ?? '', placeholder: 'How do we deploy?' });
  const when_ = h('select', null, [['read', 'When someone opens it'], ['hourly', 'Every hour'], ['daily', 'Every day'], ['manual', 'Only when I say so']].map(([v, t]) => h('option', { value: v, selected: (p?.trigger ?? 'read') === v }, t)));
  const own = h('textarea', { rows: 6, value: p?.pinned ? p.text : '', placeholder: 'Leave empty to let the page write itself' });
  const d = dialog(p ? 'Edit page' : 'New page', h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); const n = name.value.trim(); if (p && p.name !== n) await post(`/pages/${enc(p.name)}/move`, { to: n }); await api('PUT', `/pages/${enc(n)}`, { question: q.value || undefined, trigger: when_.value, ...(own.value.trim() || p?.pinned ? { pinned: own.value.trim() || null } : {}) }); d.close(); go(`pages/${enc(n)}`); render(); }) }, field('Name', name, 'Use / for folders'), field('Question it answers', q), field('Bring up to date', when_), S.admin && field('Write it yourself', own), h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Save'))));
  name.focus();
}
function editTask(t, open) {
  const text = h('input', { value: t.text, required: true, maxlength: 300 }), note = h('textarea', { rows: 2, value: t.note ?? '', placeholder: 'Where things stand' }), weight = h('input', { type: 'number', min: 0, max: 9, value: t.weight ?? 0 });
  const needs = h('select', null, h('option', { value: '' }, 'Nothing'), open.filter((o) => o.id !== t.id).map((o) => h('option', { value: o.id, selected: t.needs?.includes(o.id) }, o.text)));
  const d = dialog('Edit task', h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); await post('/tasks', { id: t.id, text: text.value, note: note.value, weight: +weight.value, needs: needs.value ? [needs.value] : [] }); d.close(); refresh(); }) }, field('Task', text), field('Note', note), h('div.two', null, field('Waits for', needs), field('Pressing, 0 to 9', weight)), h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Save'))));
  text.focus();
}
async function versions(name) { const v = await get(`/pages/${enc(name)}/history`); dialog('Earlier versions', v.length ? h('div.stack', null, v.map((x) => h('details', null, h('summary', null, time(x.at)), prose(x.text)))) : h('p.second', null, 'This page has not changed yet'), { wide: true }); }
function addWeb() { const u = h('input', { type: 'url', required: true, placeholder: 'https://' }); const d = dialog('Add a web page', h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); const r = await finished(await post('/web', { url: u.value })); d.close(); say(`${count(r.passages, 'passage')} stored${r.quarantined ? `, ${r.quarantined} held back` : ''}`); refresh(); }) }, field('Address', u, 'Web pages always count as outside text. Agents see them only when they ask for outside text.'), h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Read page')))); u.focus(); }
function bring() {
  const f = h('input', { type: 'file', required: true, accept: '.json,.jsonl' }), own = h('input', { type: 'checkbox' });
  const d = dialog('Bring from another app', h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); const r = await finished(await post('/import', { text: await f.files[0].text(), trusted: own.checked })); d.close(); say(`${count(r.chats, 'conversation')} and ${count(r.memories, 'memory', 'memories')} brought in${r.held ? `, ${r.held} held back` : ''}`); refresh(); }) }, field('Export file', f, 'conversations.json from ChatGPT or Claude, or a list of memories from another tool'), h('label.check', null, own, 'I wrote these myself, so treat them as said by me'), h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Bring in'))));
}
function newToken() {
  const name = h('input', { required: true, placeholder: 'Build server' }), access = h('select', null, h('option', { value: 'read' }, 'Read'), h('option', { value: 'write' }, 'Read and write'), h('option', { value: 'admin' }, 'Full access')), bank = h('select', null, h('option', { value: S.bank }, S.bank), h('option', { value: '*' }, 'All banks')), days = h('input', { type: 'number', min: 1, value: 90 });
  const d = dialog('New token', h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); const t = await api('POST', '/v1/tokens', { name: name.value, access: access.value, banks: [access.value === 'admin' ? '*' : bank.value], days: +days.value || undefined }); d.close(); dialog('Copy it now', h('div.stack', null, h('p.second', null, 'It is shown only once.'), h('code.token', null, t.token), h('div.actions', null, btn('Copy', act(async () => { await navigator.clipboard.writeText(t.token); say('Copied'); }), { kind: 'primary' }))), { done: () => render({ quiet: true }) }); }) }, field('Name', name), field('Access', access), field('Bank', bank), field('Ends after, days', days), h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Create token'))));
  name.focus();
}
function exportBank() {
  const p = h('input', { type: 'password', minlength: 12, required: true, autocomplete: 'new-password' });
  const d = dialog('Encrypted copy', h('form.stack', { onsubmit: act(async (e) => { e.preventDefault(); const r = await post('/export', { passphrase: p.value }); const u = URL.createObjectURL(new Blob([r.file], { type: 'application/json' })); const a = h('a', { href: u, download: `${S.bank}.knot` }); a.click(); setTimeout(() => URL.revokeObjectURL(u), 1000); d.close(); }) }, field('Passphrase', p, '12 characters or more. Without it the copy cannot be opened.'), h('div.actions', null, h('button.btn.primary', { type: 'submit' }, 'Save copy'))));
  p.focus();
}
