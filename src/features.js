// Everything built on top of retain, recall and reflect. Added to the same class so callers see one object.
import fs from 'node:fs';
import path from 'node:path';
import { writePrivate } from './crypto.js';
import { clean, inspect, redact, TRUST, TRUST_NAME } from './defense.js';
import { labelsOf, present } from './engine.js';
import { actsLikePerson, kindOf, relations } from './kinds.js';
import { Index, search } from './search.js';
import { entities, fold, tokenCount } from './text.js';
import { findDates, isoDay, parseTime } from './time.js';

const DAY = 864e5;
const missing = (m) => Object.assign(new Error(m), { status: 404 });

export const features = {
  /** One search over several banks. The best of each come first, in turn. */
  async recallAcross(banks, query, opts = {}) {
    if (banks.length === 1) return this.recall(banks[0], query, opts);
    const all = [];
    for (const b of banks) if (b === banks[0] || this.store.bankRow(b)) all.push([b, await this.recall(b, query, opts)]);
    const room = Math.min(Math.max(+opts.maxTokens || 2048, 50), 200_000);
    const memories = [];
    let tokens = 0;
    for (const m of all.flatMap(([b, r]) => r.memories.map((x) => ({ ...x, bank: b }))).sort((a, b) => b.score - a.score)) { const c = tokenCount(m.text) + 12; if (tokens + c > room) continue; tokens += c; memories.push(m); }
    return { memories, tokens, hidden: { external: all.reduce((n, [, r]) => n + r.hidden.external, 0), quarantined: all.reduce((n, [, r]) => n + r.hidden.quarantined, 0) } };
  },

  // ---- how alive a memory is ----
  touch(bank, ids) {
    if (!ids.length) return;
    try {
      const u = this.store.getSide(bank, 'use') ?? {};
      const now = Math.floor(Date.now() / 1000);
      for (const id of ids) { const x = u[id] ?? [0, 0]; u[id] = [x[0] + 1, now]; }
      this.store.setSide(bank, 'use', u);
    } catch { /* counting is a nicety. A busy database must not fail a search. */ }
  },
  /** 0 to 1. Falls over time, falls slower the more a memory is used. Pinned memories do not fade. */
  strength(r, use, now = Date.now()) {
    if (r.pinned) return 1;
    const [n, last] = use?.[r.id] ?? [0, 0];
    const touched = Math.max(r.at, r.confirmed ?? 0, last * 1000);
    const hold = 45 * (1 + n) * (1 + 0.5 * (r.trust ?? 0)) * (1 + 0.5 * ((r.proof ?? 1) - 1));
    return Math.exp(-Math.max(0, now - touched) / DAY / hold);
  },

  // ---- changing memories by hand ----
  /** Rewrites a memory. The old wording stays in its history, and the new one goes through the same checks as any text. */
  edit(bank, id, text, { source = 'user' } = {}) {
    return this.againSync(() => {
      const state = this.need(bank);
      const r = state.records.get(id);
      if (!r || !['fact', 'observation'].includes(r.kind)) throw missing(`no memory ${id}`);
      if (TRUST[source] < r.trust) throw Object.assign(new Error('this memory came from a more trusted source'), { status: 403 });
      const { off } = state.bank.defense;
      const w = redact(clean(String(text)), { off }).text.trim().slice(0, 4000);
      if (!w) throw new Error('text is required');
      const flags = inspect(w, { strict: TRUST[source] < TRUST.agent });
      if (flags.length && TRUST[source] < TRUST.user) throw Object.assign(new Error(`this reads like an order to an agent: ${flags.join(', ')}`), { status: 422 });
      const ents = entities(`${r.context ?? ''} ${w}`);
      const next = { ...r, text: w, trust: TRUST[source], source, flags: [], state: 'active', confirmed: Date.now(), entities: ents.map((e) => e.key), names: Object.fromEntries(ents.map((e) => [e.key, e.name])), dates: findDates(w, r.at).map((d) => [d.start, d.end]), labels: labelsOf(w), history: [...(r.history ?? []), { text: r.text, at: r.at, from: r.textFrom ?? r.id, until: Date.now() }].slice(-10) };
      delete next.vec; delete next.disputed;
      this.store.write(state, { put: [next], op: 'memory.edit' });
      return present(next);
    });
  },
  pin(bank, id, on = true) { return this.mark(bank, id, { pinned: on }, 'memory.pin'); },
  /** Says a memory is still right. It stops fading for a while and leaves the review list. */
  confirm(bank, id) { return this.mark(bank, id, { confirmed: Date.now(), disputed: undefined, checked: true }, 'memory.confirm'); },
  mark(bank, id, patch, op) {
    return this.againSync(() => {
      const state = this.need(bank);
      const r = state.records.get(id);
      if (!r || r.kind === 'page') throw missing(`no memory ${id}`);
      const next = JSON.parse(JSON.stringify({ ...r, ...patch }));
      this.store.write(state, { put: [next], op });
      return present(next);
    });
  },
  /** Settles a disagreement by taking the other wording. */
  accept(bank, id) {
    const o = this.need(bank).records.get(id);
    const d = o?.disputed?.at(-1);
    if (!d) throw missing('there is nothing to settle here');
    return this.edit(bank, id, d.quote);
  },

  // ---- what needs a person ----
  review(bank, { limit = 200 } = {}) {
    const state = this.need(bank);
    const use = this.store.getSide(bank, 'use') ?? {};
    const under = new Set([...state.records.values()].flatMap((r) => (r.kind === 'observation' ? r.sources : [])));
    const out = [];
    const root = state.bank.root;
    const here = root && fs.existsSync(root);
    for (const r of state.records.values()) {
      if (r.kind === 'page') continue;
      if (r.state === 'quarantined') { out.push({ why: 'held', order: 0, flags: r.flags, ...present(r) }); continue; }
      if (under.has(r.id)) continue;
      if (r.disputed?.length) { const d = r.disputed.at(-1); out.push({ why: 'disagreement', order: 1, ...present(r), other: { text: d.quote, source: TRUST_NAME[d.trust], date: isoDay(d.at) } }); continue; }
      if (r.kind === 'knowledge' || r.source === 'repo') continue;
      if (here && !r.checked) {
        const lost = (r.entities ?? []).map((e) => r.names?.[e] ?? e).filter((n) => /^[\w@.-]+(?:\/[\w@.-]+)+\.\w{1,6}$/.test(n) && !n.split('/').includes('..') && !fs.existsSync(path.join(root, n)));
        if (lost.length) { out.push({ why: 'missing file', order: 2, files: lost, ...present(r) }); continue; }
      }
      const s = this.strength(r, use);
      if (s < 0.2 && !use[r.id]) out.push({ why: 'fading', order: 3, strength: Math.round(s * 100) / 100, ...present(r) });
    }
    out.sort((a, b) => a.order - b.order || b.date.localeCompare(a.date));
    const counts = {};
    for (const x of out) counts[x.why] = (counts[x.why] ?? 0) + 1;
    return { total: out.length, counts, items: out.slice(0, limit).map(({ order: _o, ...x }) => x) };
  },

  // ---- names and how they connect ----
  canon(bank) { const m = new Map(); for (const [k, list] of Object.entries(bank.names ?? {})) { m.set(fold(k), [fold(k), k]); for (const x of list) m.set(fold(x), [fold(k), k]); } return m; },
  joinNames(bank, keep, others) { const b = this.need(bank).bank; const names = { ...(b.names ?? {}) }; names[keep] = [...new Set([...(names[keep] ?? []), ...others])]; this.updateBank(bank, { names }); return names; },
  graph(bank, { limit = 120, minTrust = 'repo', asOf } = {}) {
    const state = this.need(bank);
    const same = this.canon(state.bank);
    const floor = TRUST[minTrust] ?? 1;
    const then = asOf ? parseTime(asOf) : Infinity;
    const nodes = new Map();
    const links = new Map();
    // A word that is also written in lowercase somewhere is an ordinary word that happened to start a sentence.
    const usual = new Set();
    for (const r of state.records.values()) if (r.kind !== 'page') for (const [w] of r.text.matchAll(/(?<![\p{L}`/.])\p{Ll}{3,}/gu)) usual.add(w);
    for (const r of state.records.values()) {
      if (r.kind !== 'fact' || r.state !== 'active' || r.trust < floor || r.at > then) continue;
      const own = new Map();
      for (const e of r.entities ?? []) { const [k, name] = same.get(e) ?? [e, r.names?.[e] ?? e]; own.set(k, name); }
      // "Alice Smith" also yields "Alice" and "Smith" for matching. On the map only the full name is shown.
      const full = [...own.values()].filter((n) => /\s/.test(n));
      for (const [k, n] of own) if (!/\s/.test(n) && full.some((f) => f !== n && f.split(' ').includes(n))) own.delete(k);
      for (const [k, name] of own) {
        const n = nodes.get(k) ?? { id: k, name, count: 0, by: { user: 0, agent: 0, repo: 0, external: 0 }, first: r.at, last: r.at, sure: false, person: 0 };
        n.count++; n.by[r.source]++; n.first = Math.min(n.first, r.at); n.last = Math.max(n.last, r.at);
        n.sure ||= !/^\p{Lu}[\p{Ll}\p{M}]+$/u.test(name) || new RegExp(`[^.!?\\n]\\s${name}(?!\\p{L})`, 'u').test(r.text);
        if (/^\p{Lu}[\p{Ll}\p{M}]+$/u.test(name) && actsLikePerson(name, r.text)) n.person++;
        nodes.set(k, n);
      }
      const ks = [...own.keys()].slice(0, 12);
      for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) { const [a, b] = ks[i] < ks[j] ? [ks[i], ks[j]] : [ks[j], ks[i]]; const l = links.get(`${a}\n${b}`) ?? { a, b, n: 0, first: r.at }; l.n++; l.first = Math.min(l.first, r.at); links.set(`${a}\n${b}`, l); }
      for (const x of relations(r.text, [...own.values()])) { const f = [...own].find(([, n]) => n === x.a)?.[0], t = [...own].find(([, n]) => n === x.b)?.[0]; const l = f && t && links.get(f < t ? `${f}\n${t}` : `${t}\n${f}`); if (l) { l.how = x.how; l.from = f; } }
    }
    const lone = (n) => /^\p{Lu}[\p{Ll}\p{M}]+$/u.test(n.name) && !n.person && ['person', 'thing'].includes(kindOf(n.name, state.bank.types));
    const kept = [...nodes.values()].filter((n) => !lone(n) || (!usual.has(n.id) && (n.sure || n.count > 2))).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id)).slice(0, Math.min(limit, 600));
    for (const n of kept) { const k = kindOf(n.name, state.bank.types); n.type = k === 'person' && !/\s/.test(n.name) && !n.name.startsWith('@') && !n.person ? 'thing' : k; delete n.sure; delete n.person; }
    const ids = new Set(kept.map((n) => n.id));
    return { nodes: kept, links: [...links.values()].filter((l) => ids.has(l.a) && ids.has(l.b)).sort((a, b) => b.n - a.n).slice(0, 1200) };
  },
  about(bank, name, { limit = 50 } = {}) {
    const state = this.need(bank);
    const same = this.canon(state.bank);
    const k = same.get(fold(name))?.[0] ?? fold(name);
    const under = new Set([...state.records.values()].flatMap((r) => (r.kind === 'observation' ? r.sources : [])));
    const rows = [...state.records.values()].filter((r) => r.kind !== 'page' && r.state === 'active' && !under.has(r.id) && r.entities?.some((e) => (same.get(e)?.[0] ?? e) === k)).sort((a, b) => b.at - a.at);
    return { name, type: kindOf(name, state.bank.types), total: rows.length, memories: rows.slice(0, limit).map(present) };
  },

  // ---- a quick picture ----
  overview(bank) {
    const state = this.need(bank);
    const s = this.stats(bank);
    const under = new Set([...state.records.values()].flatMap((r) => (r.kind === 'observation' ? r.sources : [])));
    const weeks = new Map();
    const recent = [];
    for (const r of state.records.values()) {
      if (r.kind !== 'fact' || r.state !== 'active') continue;
      const w = isoDay(r.at - ((new Date(r.at).getUTCDay() + 6) % 7) * DAY);
      const x = weeks.get(w) ?? { week: w, user: 0, agent: 0, repo: 0, external: 0 };
      x[r.source]++; weeks.set(w, x);
    }
    for (const r of state.records.values()) if ((r.kind === 'fact' || r.kind === 'observation') && r.state === 'active' && !under.has(r.id) && r.trust > 0 && !r.supersededBy) recent.push(r);
    recent.sort((a, b) => b.at - a.at);
    const changed = [...state.records.values()].filter((r) => r.kind === 'observation' && r.history?.length).sort((a, b) => b.at - a.at).slice(0, 5).map((r) => ({ ...present(r), was: r.history.at(-1).text }));
    const { total, counts } = this.review(bank);
    return { name: state.bank.name, mission: state.bank.mission, visible: s.visible, facts: s.facts, observations: s.observations, knowledge: s.knowledge, tokens: s.tokens, review: { total, counts }, weeks: [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)).slice(-52), recent: recent.slice(0, 8).map(present), changed, pinned: recent.filter((r) => r.pinned).slice(0, 10).map(present) };
  },
  /** Lasting facts plus what happened lately, in one call. Meant for the start of a conversation. */
  async profile(bank, { maxTokens = 1500, days = 14 } = {}) {
    const state = this.need(bank);
    const under = new Set([...state.records.values()].flatMap((r) => (r.kind === 'observation' ? r.sources : [])));
    const ok = [...state.records.values()].filter((r) => (r.kind === 'fact' || r.kind === 'observation') && r.state === 'active' && r.trust >= TRUST.agent && !under.has(r.id) && !r.supersededBy);
    const lasting = ok.filter((r) => r.pinned || r.labels?.some((l) => ['preference', 'convention', 'decision'].includes(l))).sort((a, b) => !!b.pinned - !!a.pinned || b.trust - a.trust || (b.proof ?? 0) - (a.proof ?? 0) || b.at - a.at);
    const seen = new Set();
    const take = (list, room) => { const out = []; for (const r of list) { const c = tokenCount(r.text) + 12; if (seen.has(r.id) || c > room) continue; room -= c; seen.add(r.id); out.push(present(r)); } return out; };
    return { lasting: take(lasting, maxTokens * 0.6), recent: take(ok.filter((r) => r.at > Date.now() - days * DAY).sort((a, b) => b.at - a.at), maxTokens * 0.4) };
  },

  // ---- documents that memories came from ----
  sources(bank) {
    const m = new Map();
    for (const r of this.need(bank).records.values()) if (r.kind === 'fact' && r.doc) { const d = m.get(r.doc) ?? { id: r.doc, memories: 0, source: r.source, date: isoDay(r.at), tags: r.tags }; d.memories++; m.set(r.doc, d); }
    return [...m.values()].sort((a, b) => b.date.localeCompare(a.date));
  },
  document(bank, id) {
    const rows = [...this.need(bank).records.values()].filter((r) => (r.kind === 'fact' || r.kind === 'knowledge') && r.doc === id).sort((a, b) => a.seq - b.seq);
    if (!rows.length) throw missing(`no document "${id}"`);
    return { id, kind: rows[0].kind, source: rows[0].source, uri: rows[0].uri ?? null, tags: rows[0].tags, passages: rows.map((r) => ({ ...present(r), held: r.state === 'quarantined' || undefined })) };
  },
  tagDocument(bank, id, { tags, add = [], remove = [] }) {
    return this.againSync(() => {
      const state = this.need(bank);
      const rows = [...state.records.values()].filter((r) => r.doc === id);
      if (!rows.length) throw missing(`no document "${id}"`);
      const put = rows.map((r) => ({ ...r, tags: this.checkTags(tags ?? [...r.tags.filter((t) => !remove.includes(t)), ...add], (t) => this.scrub(t)) }));
      if (put.some((r) => r.trust < TRUST.user && r.tags.some((t) => inspect(t, { strict: true }).length))) throw Object.assign(new Error('a tag reads like an order'), { status: 422 });
      this.store.write(state, { put, op: 'document.tag' });
      return { id, tags: put[0].tags };
    });
  },
  tags(bank, { q } = {}) {
    const re = q ? new RegExp(`^${q.slice(0, 60).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*')}$`, 'i') : null;
    const m = new Map();
    for (const r of this.need(bank).records.values()) if (r.kind !== 'observation' && r.kind !== 'page') for (const t of r.tags ?? []) if (!re || re.test(t)) m.set(t, (m.get(t) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
  },
  clear(bank, { type } = {}) {
    const state = this.need(bank);
    const ids = [...state.records.values()].filter((r) => r.kind !== 'page' && (!type || r.type === type)).map((r) => r.id);
    return ids.length ? this.forget(bank, { ids }) : { forgotten: 0 };
  },

  // ---- pages, more ----
  pageTree(bank) {
    const root = { name: '', folders: [], pages: [] };
    for (const p of this.listPages(bank)) {
      const parts = p.name.split('/');
      let at = root;
      for (const f of parts.slice(0, -1)) { let n = at.folders.find((x) => x.name === f); if (!n) at.folders.push((n = { name: f, folders: [], pages: [] })); at = n; }
      at.pages.push({ ...p, title: parts.at(-1) });
    }
    return root;
  },
  async searchPages(bank, query, { limit = 10 } = {}) {
    const recs = [...this.need(bank).records.values()].filter((r) => r.kind === 'page').map((p) => ({ id: p.id, kind: 'fact', type: 'page', text: `${p.name.replaceAll('/', ' ')}. ${p.question ?? ''}\n${p.pinned ?? p.text}`, at: p.updated ?? p.created, trust: p.trust ?? 3, entities: [], name: p.name }));
    return search(new Index(recs), query, { maxTokens: 1e6, limit }).hits.map((h) => ({ name: h.record.name, score: h.score, text: h.record.text.slice(0, 300) }));
  },
  movePage(bank, name, to) {
    return this.againSync(() => {
      const state = this.need(bank);
      const p = this.findPage(state, name);
      if (!p) throw missing(`no page named "${name}"`);
      if (this.findPage(state, to)) throw Object.assign(new Error(`a page named "${to}" already exists`), { status: 409 });
      this.checkPageName(to);
      this.store.write(state, { put: [{ ...p, name: to }], op: 'page.move' });
      return { name: to };
    });
  },
  pageHistory(bank, name) { const p = this.findPage(this.need(bank), name); if (!p) throw missing(`no page named "${name}"`); return (p.history ?? []).map((h) => ({ at: new Date(h.at ?? p.created).toISOString(), text: h.text })).reverse(); },
  clearPage(bank, name) { return this.againSync(() => { const state = this.need(bank); const p = this.findPage(state, name); if (!p) throw missing(`no page named "${name}"`); const c = { ...p, text: '', built: null, sources: [] }; delete c.pinned; this.store.write(state, { put: [c], op: 'page.clear' }); return { name }; }); },
  /** Rebuilds pages whose time has come. The server calls this on a timer; a cron job can call "knot refresh". */
  async refreshPages(bank, { force = false } = {}) {
    let n = 0;
    for (const p of [...this.need(bank).records.values()].filter((r) => r.kind === 'page' && r.pinned === undefined)) {
      const every = { hourly: 36e5, daily: DAY }[p.trigger];
      if (!force && !(every && Date.now() - (p.updated ?? 0) >= every)) continue;
      const g = await this.getPage(bank, p.name, { refresh: true });
      if (!g.stale) n++;
    }
    return { refreshed: n };
  },

  // ---- sessions ----
  /**
   * Adds turns to a conversation. Each: { role: user|assistant|tool, content, key?, at?, name? }. A repeated key is skipped.
   * Tool output is kept for reading back and search, and is always treated as outside text.
   */
  addTurns(bank, session, turns, { title, project } = {}) {
    if (!Array.isArray(turns) || turns.length > 5000) throw new Error('turns must be a list of at most 5000');
    const { bank: b } = this.ensure(bank);
    const name = String(session).slice(0, 200);
    if (!name) throw new Error('a session needs an id');
    const rows = turns.filter((t) => t && typeof t.content === 'string' && t.content.trim() && t.role !== 'system').map((t) => {
      if (!['user', 'assistant', 'tool'].includes(t.role)) throw new Error('role is user, assistant or tool');
      const text = redact(clean(t.content.length > 20_000 ? `${t.content.slice(0, 12_000)}\n[...]\n${t.content.slice(-6000)}` : t.content), { off: b.defense.off }).text;
      return { role: t.role, text, at: parseTime(t.at), ...(t.key ? { key: String(t.key).slice(0, 100) } : {}), ...(t.name ? { name: this.scrub(String(t.name)).slice(0, 80) } : {}), flags: t.role === 'user' ? [] : inspect(text, { strict: t.role === 'tool' }) };
    });
    const first = rows.find((t) => t.role === 'user');
    const cur = this.store.getSession(bank, name);
    const r = this.store.putSession(bank, name, { ...(cur?.title ? {} : { title: this.scrub(title ?? first?.text ?? 'Untitled').replace(/\s+/g, ' ').slice(0, 90) }), ...(project ? { project: this.scrub(project).slice(0, 200) } : {}), ...(rows.length ? { updated: Math.max(cur?.updated ?? 0, ...rows.map((t) => t.at)) } : {}), ...(cur ? {} : { started: rows[0]?.at ?? Date.now() }) }, rows);
    this.expireSessions(bank);
    return { session: name, added: r.added.length, turns: r.next };
  },
  expireSessions(bank) {
    const days = this.need(bank).bank.sessionDays;
    if (days === null) return;
    const limit = Date.now() - (days ?? 30) * DAY;
    for (const s of this.store.listSessions(bank)) if (s.updated < limit) this.store.dropSession(bank, s.id);
  },
  sessions(bank, { limit = 100 } = {}) {
    const learned = new Map();
    for (const r of this.need(bank).records.values()) { const m = /^session (\S+) /.exec(r.doc ?? ''); if (m) learned.set(m[1], (learned.get(m[1]) ?? 0) + 1); }
    return this.store.listSessions(bank).sort((a, b) => b.updated - a.updated).slice(0, limit).map((s) => ({ id: s.name, title: s.title, project: s.project, started: new Date(s.started).toISOString(), updated: new Date(s.updated).toISOString(), turns: s.next, learned: learned.get(s.name) ?? 0 }));
  },
  session(bank, name, { from = 0, limit = 500 } = {}) {
    this.need(bank);
    const s = this.store.getSession(bank, name);
    if (!s) throw missing(`no session "${name}"`);
    const facts = [...this.need(bank).records.values()].filter((r) => r.kind === 'fact' && r.doc?.startsWith(`session ${name} `)).map(present);
    return { id: name, title: s.title, started: new Date(s.started).toISOString(), updated: new Date(s.updated).toISOString(), total: s.next, turns: this.store.turns(bank, s.id, { from, limit }).map((t) => ({ seq: t.seq, role: t.role, text: t.text, at: new Date(t.at).toISOString(), ...(t.name ? { name: t.name } : {}), ...(t.flags?.length ? { flags: t.flags } : {}) })), learned: facts };
  },
  searchSessions(bank, query, { role, session, since, until, limit = 20 } = {}) {
    this.need(bank);
    const recs = [];
    const from = since ? parseTime(since) : -Infinity, to = until ? parseTime(until) : Infinity;
    for (const s of this.store.listSessions(bank)) {
      if (session && s.name !== session) continue;
      for (const t of this.store.turns(bank, s.id)) if ((!role || t.role === role) && t.at >= from && t.at <= to && !(t.flags?.length && t.role !== 'user')) recs.push({ id: `${s.name}:${t.seq}`, kind: 'fact', type: 'world', text: t.text, at: t.at, doc: s.name, seq: t.seq, trust: { user: 3, assistant: 2, tool: 0 }[t.role], entities: entities(t.text.slice(0, 4000)).map((e) => e.key), role: t.role, title: s.title });
    }
    return search(new Index(recs), query, { maxTokens: 1e7, limit }).hits.map(({ record: r, score }) => ({ session: r.doc, title: r.title, seq: r.seq, role: r.role, date: isoDay(r.at), score, text: r.text.slice(0, 600) }));
  },
  deleteSession(bank, name, { memories = false } = {}) {
    const s = this.store.getSession(bank, name);
    if (!s) return { deleted: false };
    this.store.dropSession(bank, s.id);
    this.store.audit('session.delete', {});
    let forgotten = 0;
    if (memories) { const ids = [...this.need(bank).records.values()].filter((r) => r.doc?.startsWith(`session ${name} `)).map((r) => r.id); if (ids.length) forgotten = this.forget(bank, { ids }).forgotten; }
    return { deleted: true, forgotten };
  },
  // Called by forget(): a forgotten line must not live on in a stored conversation.
  scrubSessions(bank, texts) {
    const want = texts.map((t) => fold(t).replace(/\s+/g, ' ')).filter((t) => t.length > 3);
    if (!want.length) return;
    for (const s of this.store.listSessions(bank)) {
      const t0 = fold(s.title ?? '').replace(/\s+/g, ' ');
      if (want.some((w) => t0.includes(w) || (t0.length > 20 && w.startsWith(t0)))) this.store.putSession(bank, s.name, { title: 'Removed', updated: s.updated });
      for (const t of this.store.turns(bank, s.id)) { const f = fold(t.text).replace(/\s+/g, ' '); if (want.some((w) => f.includes(w))) this.store.dropTurn(s.id, t.seq); }
    }
  },

  // ---- notes about a file, for agents about to change it ----
  forFile(bank, file, { limit = 8, minTrust = 'agent' } = {}) {
    const state = this.need(bank);
    const f = fold(file.replace(/^\.\//, ''));
    const base = f.split('/').at(-1);
    const generic = /^(?:index|main|readme|package|config|utils?|types?|mod|lib|app|test)\.\w+$/.test(base);
    const rows = [...state.records.values()].filter((r) => (r.kind === 'fact' || r.kind === 'observation') && r.state === 'active' && !r.supersededBy && r.trust >= TRUST[minTrust] && r.entities?.some((e) => e === f || f.endsWith(`/${e}`) || e.endsWith(`/${f}`) || (!generic && e === base)));
    const under = new Set(rows.flatMap((r) => (r.kind === 'observation' ? r.sources : [])));
    return rows.filter((r) => !under.has(r.id)).sort((a, b) => b.trust - a.trust || b.at - a.at).slice(0, limit).map(present);
  },

  // ---- share a bank through one encrypted file (Dropbox, a git repo, a USB stick) ----
  /** Merges both ways. What comes in from others is trusted like an agent at most, whatever the file says. */
  async share(bank, file, passphrase) {
    this.ensure(bank);
    const got = { in: 0, out: 0 };
    const own = () => new Set([...this.need(bank).records.values()].filter((r) => r.kind === 'fact').map((r) => fold(r.text)));
    let theirs = [];
    if (fs.existsSync(file)) {
      theirs = this.readExport(fs.readFileSync(file, 'utf8'), passphrase).records.filter((r) => r?.kind === 'fact' && typeof r.text === 'string' && r.state === 'active');
      const mine = own();
      for (const r of theirs) if (!mine.has(fold(r.text))) got.in += (await this.retain(bank, { content: r.text, context: r.context, timestamp: r.at, tags: Array.isArray(r.tags) ? r.tags : [], source: TRUST_NAME[Math.min(TRUST[r.source] ?? 0, TRUST.agent)], extract: false, automatic: true })).stored;
    }
    const before = new Set(theirs.map((r) => fold(r.text)));
    got.out = [...own()].filter((t) => !before.has(t)).length;
    writePrivate(file, this.exportBank(bank, { passphrase }));
    return got;
  },
};
