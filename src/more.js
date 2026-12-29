// Curation, upkeep and overview. Added to the same class as everything else.
import fs from 'node:fs';
import { SCRYPT, open, passKey, randomId, seal, writePrivate } from './crypto.js';
import crypto from 'node:crypto';
import { clean, inspect, redact, TRUST } from './defense.js';
import { present } from './engine.js';

import { meaning } from './meaning.js';
import { moved } from './project.js';
import { fold, terms } from './text.js';
import { isoDay } from './time.js';

const DAY = 864e5;
const missing = (m) => Object.assign(new Error(m), { status: 404 });
const CAUSE = /\b(?:because|so that|therefore|that is why|that's why|as a result|caused by|due to|to fix|in order to|otherwise|since (?:it|the|we|they))\b/i;

// How alike two words are, 0 to 1, by their three-letter pieces.
const grams = (w) => { const s = `  ${w} `; const o = new Set(); for (let i = 0; i < s.length - 2; i++) o.add(s.slice(i, i + 3)); return o; };
function alike(a, b) { const x = grams(a), y = grams(b); let c = 0; for (const g of x) if (y.has(g)) c++; return c / (x.size + y.size - c); }
/**
 * Could these be two spellings of one name? Careful on purpose: "Room 101" and "Room 102" are two rooms,
 * "Omar Khan" and "Omar Said" are two people. It only ever makes a suggestion, a person decides.
 */
export function maybeSame(a, b) {
  const x = fold(a), y = fold(b);
  if (x === y) return true;
  const nx = x.match(/\d+/g) ?? [], ny = y.match(/\d+/g) ?? [];
  if (nx.join() !== ny.join()) return false;
  const flat = (s) => s.replace(/[\s._-]+|\.(?:js|io|com|ai)$/g, '');
  if (flat(x) === flat(y)) return true;
  if (/[/]/.test(x + y)) return false; // two paths are two files
  const wx = x.split(/[\s._-]+/), wy = y.split(/[\s._-]+/);
  if (wx.length > 1 || wy.length > 1) {
    const [s, l] = wx.length <= wy.length ? [wx, wy] : [wy, wx];
    return s.length > 1 && s.every((w) => l.some((o) => o === w || (Math.min(w.length, o.length) > 1 && (o.startsWith(w) || w.startsWith(o))) || alike(w, o) >= 0.5)) && alike(x, y) >= 0.45;
  }
  if (Math.min(x.length, y.length) < 4) return false;
  return (Math.min(x.length, y.length) >= 5 && (x.startsWith(y) || y.startsWith(x)) && Math.abs(x.length - y.length) <= 3) || alike(x, y) >= 0.6;
}

export const more = {
  // ---- set aside, and bring back ----
  /** Takes a memory out of use without deleting it. Beliefs built on it are worked out again without it. */
  retire(bank, ids, { reason } = {}) {
    return this.againSync(() => {
      const state = this.need(bank);
      const pick = new Set();
      for (const id of [].concat(ids)) { const r = state.records.get(id); if (!r || r.kind === 'page') throw missing(`no memory ${id}`); if (r.state !== 'active') continue; pick.add(id); if (r.kind === 'observation') for (const s of r.sources) pick.add(s); }
      if (!pick.size) return { retired: 0 };
      const res = { put: new Map(), del: new Set() };
      this.dropSources(state, pick, res);
      const why = reason ? this.scrub(String(reason)).slice(0, 300) : undefined;
      for (const id of pick) { const r = state.records.get(id); if (r.kind === 'observation') { res.put.delete(id); res.del.add(id); continue; } const n = { ...r, state: 'retired', retired: Date.now(), ...(why ? { reason: why } : {}) }; delete n.supersededBy; res.put.set(id, n); }
      this.store.write(state, { put: [...res.put.values()], del: [...res.del], op: 'memory.retire', detail: { count: pick.size } });
      return { retired: pick.size };
    });
  },
  restore(bank, ids) {
    return this.againSync(() => {
      const state = this.need(bank);
      const back = [].concat(ids).map((id) => state.records.get(id)).filter((r) => r?.state === 'retired').map((r) => { const { retired: _r, reason: _w, ...n } = r; return { ...n, state: 'active', confirmed: Date.now() }; });
      if (!back.length) return { restored: 0 };
      const obs = this.consolidate(state, back);
      this.store.write(state, { put: [...back, ...obs.put.values()], del: [...obs.del], op: 'memory.restore', detail: { count: back.length } });
      return { restored: back.length };
    });
  },
  retired(bank) { return [...this.need(bank).records.values()].filter((r) => r.state === 'retired').sort((a, b) => b.retired - a.retired).map((r) => ({ ...present(r), reason: r.reason ?? null, retired: isoDay(r.retired) })); },
  /** Lines from the same place that give the reason for this one, or follow from it. */
  reasons(bank, r) {
    if (!r.doc || r.kind !== 'fact') return [];
    return [...this.need(bank).records.values()].filter((o) => o.kind === 'fact' && o.doc === r.doc && o.state === 'active' && Math.abs(o.seq - r.seq) === 1 && (o.seq > r.seq ? CAUSE.test(o.text) : CAUSE.test(r.text))).map((o) => ({ id: o.id, text: o.text, how: o.seq > r.seq ? 'reason' : 'follows from' }));
  },

  // ---- sorting into your own categories ----
  // { topic: { billing: 'invoices, refunds and card payments', shipping: 'couriers and delivery times' } }
  checkSort(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('sort must be an object like { topic: { billing: "words that describe it" } }');
    const out = {};
    for (const [group, values] of Object.entries(v).slice(0, 20)) {
      if (!/^[a-z][a-z0-9 _-]{0,23}$/i.test(group) || ['__proto__', 'constructor', 'prototype'].includes(group) || !values || typeof values !== 'object') throw new Error('a category name uses letters and numbers');
      out[group] = Object.fromEntries(Object.entries(values).filter(([k]) => !['__proto__', 'constructor', 'prototype'].includes(k)).slice(0, 40).map(([k, d]) => [this.scrub(k).trim().slice(0, 40), this.scrub(String(d ?? '')).slice(0, 300)]));
    }
    return out;
  },
  /** Gives each new memory a "group:value" tag when it clearly belongs. Uses shared words first, then meaning. */
  sorter(bank) {
    const groups = Object.entries(bank.sort ?? {}).map(([g, values]) => [g, Object.entries(values).map(([name, about]) => ({ name, words: new Set(terms(`${name} ${about}`)), vec: meaning(`${name}: ${about}`) }))]);
    if (!groups.length) return () => [];
    return (text) => {
      const own = new Set(terms(text)), v = meaning(text), out = [];
      for (const [g, values] of groups) {
        const ranked = values.map((c) => { let shared = 0, dot = 0; for (const w of c.words) if (own.has(w)) shared++; if (v && c.vec) for (let i = 0; i < v.length; i++) dot += v[i] * c.vec[i]; return { name: c.name, shared, score: shared * 0.25 + dot }; }).sort((a, b) => b.score - a.score);
        const [a, b] = ranked;
        if (a && (a.shared > 0 || a.score > 0.42) && (!b || a.score - b.score > 0.06)) out.push(`${g}:${a.name}`);
      }
      return out;
    };
  },
  /** Applies the categories to what is already stored. */
  resort(bank) {
    return this.againSync(() => {
      const state = this.need(bank), label = this.sorter(state.bank), groups = Object.keys(state.bank.sort ?? {});
      const put = [];
      for (const r of state.records.values()) {
        if (r.kind === 'page' || r.state !== 'active') continue;
        const tags = [...new Set([...(r.tags ?? []).filter((t) => !groups.some((g) => t.startsWith(`${g}:`))), ...label(r.text)])].slice(0, 20);
        if (tags.join('\n') !== (r.tags ?? []).join('\n')) put.push({ ...r, tags });
      }
      if (put.length) this.store.write(state, { put, op: 'memory.sort', detail: { count: put.length } });
      return { sorted: put.length };
    });
  },

  // ---- names that may be one ----
  lookalikes(bank, { limit = 20 } = {}) {
    const { nodes } = this.graph(bank, { limit: 400, minTrust: 'external' });
    const no = new Set(this.store.getSide(bank, 'notsame') ?? []);
    const out = [];
    for (let i = 0; i < nodes.length && out.length < limit; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      if (['file', 'issue', 'code'].includes(a.type) || ['file', 'issue', 'code'].includes(b.type) || no.has([a.id, b.id].sort().join('\n'))) continue;
      if (maybeSame(a.name, b.name)) out.push({ keep: a.name, other: b.name, counts: [a.count, b.count] });
    }
    return out;
  },
  notSame(bank, a, b) { this.need(bank); const l = this.store.getSide(bank, 'notsame') ?? []; const k = [fold(a), fold(b)].sort().join('\n'); if (!l.includes(k)) this.store.setSide(bank, 'notsame', [...l, k].slice(-1000)); return { ok: true }; },

  // ---- open work, handed from one session to the next ----
  tasks(bank, { all = false } = {}) {
    this.need(bank);
    const list = this.store.getSide(bank, 'tasks') ?? [];
    const open_ = new Set(list.filter((t) => t.state !== 'done').map((t) => t.id));
    const rank = { doing: 0, open: 1, done: 3 };
    return list.filter((t) => all || t.state !== 'done').map((t) => ({ ...t, waitsFor: (t.needs ?? []).filter((n) => open_.has(n)) })).sort((a, b) => (rank[a.state] + (a.waitsFor.length ? 1.5 : 0)) - (rank[b.state] + (b.waitsFor.length ? 1.5 : 0)) || b.weight - a.weight || a.made - b.made);
  },
  setTask(bank, t, { source = 'user' } = {}) {
    this.ensure(bank);
    return this.store.tx(() => {
      const list = this.store.getSide(bank, 'tasks') ?? [];
      const old = t.id ? list.find((x) => x.id === t.id) : null;
      if (t.id && !old) throw missing(`no task ${t.id}`);
      if (t.state !== undefined && !['open', 'doing', 'done'].includes(t.state)) throw new Error('state is open, doing or done');
      const words = (x, n) => { const w = redact(clean(String(x))).text.replace(/\s+/g, ' ').trim().slice(0, n); if (TRUST[source] < TRUST.user && inspect(w).length) throw Object.assign(new Error('this reads like an order to an agent'), { status: 422 }); return w; };
      if (old && TRUST[source] < TRUST[old.source] && t.text !== undefined) throw Object.assign(new Error('the user wrote this task. Its wording cannot be changed from here.'), { status: 403 });
      const text = t.text !== undefined ? words(t.text, 300) : old?.text;
      if (!text) throw new Error('a task needs text');
      const needs = t.needs !== undefined ? [].concat(t.needs).filter((n) => list.some((x) => x.id === n) && n !== t.id).slice(0, 20) : old?.needs ?? [];
      const next = { id: old?.id ?? randomId(3), text, state: t.state ?? old?.state ?? 'open', needs, weight: Math.max(0, Math.min(9, Math.round(+(t.weight ?? old?.weight ?? 0)) || 0)), note: t.note !== undefined ? words(t.note, 500) : old?.note ?? '', source: old?.source ?? source, made: old?.made ?? Date.now(), changed: Date.now() };
      const rest = list.filter((x) => x.id !== next.id);
      const done = rest.filter((x) => x.state === 'done').sort((a, b) => b.changed - a.changed).slice(0, 200);
      if (rest.length - done.length >= 300) throw new Error('300 open tasks is the limit');
      this.store.setSide(bank, 'tasks', [...rest.filter((x) => x.state !== 'done'), ...done, next]);
      this.store.audit(old ? 'task.change' : 'task.add', { source });
      return next;
    });
  },
  dropTask(bank, id) { this.need(bank); return this.store.tx(() => { const l = this.store.getSide(bank, 'tasks') ?? []; const n = l.filter((t) => t.id !== id); this.store.setSide(bank, 'tasks', n); return { deleted: n.length < l.length }; }); },

  // ---- what happened lately ----
  recap(bank, { days = 7, until } = {}) {
    const state = this.need(bank);
    const to = until ? Date.parse(until) : Date.now(), from = to - Math.max(1, Math.min(3660, +days || 7)) * DAY;
    const within = (t) => t > from && t <= to;
    const under = new Set([...state.records.values()].flatMap((r) => (r.kind === 'observation' ? r.sources : [])));
    const fresh = [...state.records.values()].filter((r) => (r.kind === 'fact' || r.kind === 'observation') && r.state === 'active' && r.trust > 0 && !under.has(r.id) && within(r.at));
    const by = (l) => fresh.filter((r) => r.labels?.includes(l)).sort((a, b) => b.at - a.at);
    const g = this.graph(bank, { limit: 600 });
    const talks = this.store.listSessions(bank).filter((s) => within(s.updated));
    const use = this.store.getSide(bank, 'use') ?? {};
    const taken = new Set();
    const only = (list, n) => list.filter((r) => !taken.has(r.id)).slice(0, n).map((r) => { taken.add(r.id); return present(r); });
    return {
      from: isoDay(from), to: isoDay(to), learned: fresh.length, conversations: talks.length,
      decisions: only(by('decision'), 8), fixes: only([...by('fix'), ...by('problem')], 8), rules: only([...by('convention'), ...by('preference')], 8),
      changed: [...state.records.values()].filter((r) => r.kind === 'observation' && r.history?.some((h) => within(h.until ?? 0))).map((r) => ({ ...present(r), was: r.history.at(-1).text })).slice(0, 8),
      newNames: g.nodes.filter((n) => within(n.first)).slice(0, 12).map((n) => ({ name: n.name, type: n.type, by: n.by })),
      busiest: g.nodes.map((n) => ({ name: n.name, by: n.by, count: fresh.filter((r) => r.entities?.includes(n.id)).length })).filter((n) => n.count > 1).sort((a, b) => b.count - a.count).slice(0, 5),
      helped: Object.entries(use).filter(([, u]) => u[2] && within(u[1] * 1000)).map(([id, u]) => [state.records.get(id), u[2]]).filter(([r]) => r?.state === 'active').sort((a, b) => b[1] - a[1]).slice(0, 5).map(([r, n]) => ({ ...present(r), helped: n })),
      done: (this.store.getSide(bank, 'tasks') ?? []).filter((t) => t.state === 'done' && within(t.changed)).slice(0, 12).map((t) => t.text),
    };
  },
  /** Notes the agent was given, and then made use of. Such notes stay strong. */
  credit(bank, ids, said) {
    if (!ids.length || !said) return 0;
    const state = this.need(bank), heard = new Set(terms(said)), use = this.store.getSide(bank, 'use') ?? {}, now = Math.floor(Date.now() / 1000);
    let n = 0;
    for (const id of new Set(ids)) {
      const r = state.records.get(id);
      if (!r?.text) continue;
      const own = [...new Set(terms(r.text))].filter((w) => w.length > 3);
      if (own.length < 3 || own.filter((w) => heard.has(w)).length / own.length < 0.6) continue;
      const u = use[id] ?? [0, 0]; use[id] = [u[0] + 1, now, (u[2] ?? 0) + 1]; n++;
    }
    if (n) this.store.setSide(bank, 'use', use);
    return n;
  },

  // ---- off the record ----
  /** While this is on nothing an agent does is saved. With notes: false it is shown nothing either. */
  pause(bank, { hours, notes = true } = {}) {
    if (hours !== undefined && !(hours > 0 && hours <= 720)) throw new Error('hours must be between 0 and 720');
    this.ensure(bank);
    this.resume(bank, { quiet: true });
    const q = this.store.getSide(bank, 'quiet') ?? [], now = Date.now();
    this.store.setSide(bank, 'quiet', [...q, { from: now, to: hours ? now + hours * 36e5 : null, notes: notes !== false }].slice(-200));
    this.store.audit('pause', { bank: this.need(bank).bank.id });
    return this.offRecord(bank);
  },
  resume(bank, { quiet = false } = {}) {
    const now = Date.now(), q = this.store.getSide(bank, 'quiet') ?? [];
    if (q.some((w) => w.to === null || w.to > now)) { this.store.setSide(bank, 'quiet', q.map((w) => (w.to === null || w.to > now ? { ...w, to: now } : w))); if (!quiet) this.store.audit('resume', { bank: this.need(bank).bank.id }); }
    return this.offRecord(bank);
  },
  offRecord(bank, at = Date.now()) {
    const w = this.store.bankRow(bank) && (this.store.getSide(bank, 'quiet') ?? []).find((x) => at >= x.from && (x.to === null || at < x.to));
    return w ? { on: true, notes: w.notes, since: new Date(w.from).toISOString(), until: w.to ? new Date(w.to).toISOString() : null } : { on: false, notes: true };
  },

  // ---- has the code moved on? ----
  /** Marks notes that name a file which changed, or went away, after the note was written. */
  checkMoved(bank, memories, root = this.need(bank).bank.root) {
    if (!root || !memories.length || !fs.existsSync(root)) return memories;
    const state = this.need(bank);
    const m = moved(root, memories.map((x) => ({ id: x.id, text: x.text, at: new Date(state.records.get(x.id)?.at ?? NaN).getTime() ? new Date(state.records.get(x.id).at).toISOString() : x.date })));
    return memories.map((x) => (m.has(x.id) ? { ...x, moved: m.get(x.id) } : x));
  },

  // ---- models in use: what was sent where, never the text itself ----
  logged(call) {
    if (!call) return null;
    return async (system, user) => {
      const t = Date.now(), c = this.store.config.llm ?? {};
      const row = { at: new Date().toISOString(), model: `${c.provider ?? 'custom'} ${c.model ?? ''}`.trim(), sent: system.length + user.length };
      const done = (x) => { try { this.calls = [...(this.calls ?? []), { ...row, ms: Date.now() - t, ...x }].slice(-200); } catch { /* a log must not break the work */ } };
      try { const r = await call(system, user); done({ ok: true, got: JSON.stringify(r ?? '').length }); return r; } catch (e) { done({ ok: false, error: e.message.slice(0, 200) }); throw e; }
    };
  },

  // ---- moving house ----
  renameBank(name, next) { this.checkBankName(next); return this.publicBank(this.store.renameBank(name, next)); },
  /** Every bank in one encrypted file, with conversations, tasks and settings. */
  backup(file, passphrase) {
    if (typeof passphrase !== 'string' || passphrase.length < 12) throw new Error('the passphrase must have at least 12 characters');
    const banks = this.listBanks().map(({ name }) => { const s = this.need(name); return { name, body: s.bank, records: [...s.records.values()], sessions: this.store.listSessions(name).map((x) => ({ ...x, turns: this.store.turns(name, x.id) })), tasks: this.store.getSide(name, 'tasks') ?? [], use: this.store.getSide(name, 'use') ?? {} }; });
    const salt = crypto.randomBytes(16);
    writePrivate(file, JSON.stringify({ format: 'forgetmeknot-backup', version: 1, salt: salt.toString('hex'), body: seal(passKey(passphrase, salt, SCRYPT), JSON.stringify({ made: new Date().toISOString(), banks }), 'backup:1').toString('base64') }));
    this.store.audit('backup', { banks: banks.length });
    return { file, banks: banks.length, memories: banks.reduce((n, b) => n + b.records.length, 0) };
  },
  /** Puts a backup back. Banks that already exist are left alone. */
  restoreBackup(file, passphrase) {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (d.format !== 'forgetmeknot-backup') throw new Error('this is not a forgetmeknot backup');
    let inner;
    try { inner = JSON.parse(open(passKey(passphrase, Buffer.from(String(d.salt), 'hex'), SCRYPT), Buffer.from(String(d.body), 'base64'), 'backup:1')); } catch { throw new Error('wrong passphrase, or the file was changed'); }
    const res = { restored: [], skipped: [] };
    for (const b of inner.banks) {
      if (this.store.bankRow(b.name)) { res.skipped.push(b.name); continue; }
      const { id: _i, version: _v, digest: _d, name: _n, ...body } = b.body;
      this.store.createBank(b.name, body);
      const ids = b.records;
      this.store.write(this.need(b.name), { put: ids, op: 'restore', detail: { count: ids.length } });
      for (const { turns, name, id: _x, next: _q, ...s } of b.sessions) this.store.putSession(b.name, name, s, turns.map(({ seq: _s, ...t }) => t));
      this.store.setSide(b.name, 'tasks', b.tasks); this.store.setSide(b.name, 'use', b.use);
      res.restored.push(b.name);
    }
    return res;
  },
};

