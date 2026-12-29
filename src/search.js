// In-memory search over one bank: keywords (BM25), meaning (embeddings, when configured), links and time.
import { family } from './family.js';
import { entities, fold, terms, tokenCount, words } from './text.js';
import { findDates } from './time.js';

const B = 0.6, K1 = 1.2;
const DAY = 864e5;
// Shared across index rebuilds. Record objects are replaced, never edited, so this cannot go stale.
const memo = new WeakMap();
const termsOf = (r) => { let t = memo.get(r); if (!t) memo.set(r, (t = terms(r.text))); return t; };
const trigrams = (w) => { const s = `^${w}$`; const o = new Set(); for (let i = 0; i < s.length - 2; i++) o.add(s.slice(i, i + 3)); return o; };

export class Index {
  constructor(records, { neighbours = 0.25 } = {}) {
    this.docs = [];
    this.pos = new Map();
    this.post = new Map();
    this.ents = new Map();
    this.byDoc = new Map();
    for (const r of records) {
      if (!r.text || (r.state && r.state !== 'active') || r.kind === 'page') continue;
      const d = { r, terms: termsOf(r), len: 0 };
      this.pos.set(r.id, this.docs.length);
      this.docs.push(d);
      if (r.doc) { if (!this.byDoc.has(r.doc)) this.byDoc.set(r.doc, new Map()); this.byDoc.get(r.doc).set(r.seq, d); }
    }
    let total = 0;
    const tf = new Map(); // reused for every record to keep memory flat
    this.docs.forEach((d, i) => {
      tf.clear();
      let len = 0;
      const add = (list, w) => { for (const t of list) tf.set(t, (tf.get(t) || 0) + w); len += w * list.length; };
      add(d.terms, 1);
      if (d.r.context) add(terms(d.r.context), 0.5);
      if (d.r.tags?.length) add(terms(d.r.tags.join(' ')), 0.5);
      // A reply often only makes sense next to the line before it, so neighbours count a little.
      if (neighbours && d.r.doc && d.r.kind === 'fact') for (const k of [-1, 1]) { const n = this.byDoc.get(d.r.doc).get(d.r.seq + k); if (n) add(n.terms, neighbours); }
      d.len = len;
      total += len;
      // Postings are flat: record, weight, record, weight...
      for (const [t, f] of tf) { const p = this.post.get(t); if (p) p.push(i, f); else this.post.set(t, [i, f]); }
      for (const e of d.r.entities || []) { if (!this.ents.has(e)) this.ents.set(e, new Set()); this.ents.get(e).add(i); }
    });
    this.avg = total / (this.docs.length || 1) || 1;
  }

  idf(t) { const n = (this.post.get(t)?.length || 0) / 2; return Math.log(1 + (this.docs.length - n + 0.5) / (n + 0.5)); }

  // Unknown query words are matched to close spellings in the vocabulary ("postgress" finds "postgres").
  expand(qs) {
    const out = new Map();
    for (const q of qs) {
      if (this.post.has(q)) { out.set(q, 1); continue; }
      if (q.length < 4) continue;
      const g = trigrams(q);
      const near = [];
      for (const v of this.post.keys()) {
        if (Math.abs(v.length - q.length) > 3 || v.length < 4) continue;
        let c = 0;
        const h = trigrams(v);
        for (const x of h) if (g.has(x)) c++;
        const s = (2 * c) / (g.size + h.size);
        if (s >= 0.5) near.push([v, s]);
      }
      near.sort((a, b) => b[1] - a[1]).slice(0, 3).forEach(([v, s]) => out.set(v, Math.max(out.get(v) || 0, s * 0.7)));
    }
    return out;
  }

  bm25(weights) {
    const s = new Map();
    for (const [t, w] of weights) {
      const p = this.post.get(t);
      if (!p) continue;
      const idf = this.idf(t);
      for (let k = 0; k < p.length; k += 2) { const i = p[k], f = p[k + 1]; s.set(i, (s.get(i) || 0) + w * idf * (f * (K1 + 1)) / (f + K1 * (1 - B + B * this.docs[i].len / this.avg))); }
    }
    return s;
  }
}

const ranked = (m) => [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
const overlap = (r, spans, slack = 0) => {
  const own = [...(r.dates || []), [r.at, r.at]];
  return spans.some(({ start, end }) => own.some(([a, b]) => a <= end + slack && b >= start - slack));
};

// What each signal is worth. Fitted by tools/fit-weights.mjs on conversations that the published scores leave out.
// Lines of a conversation ("Mira: at the lighthouse") are judged differently from notes and documents. Each has one set for
// when the network has read the candidates and one for the words, vectors and links alone. All of them end up as a chance.
const SIGNALS = ['words', 'cover', 'phrase', 'meaning', 'before', 'after', 'date', 'who', 'names', 'length', 'wordRank', 'meaningRank'];
export const WEIGHTS = {
  talk: {
    quick: { words: 1.189, cover: 0.728, phrase: 2.931, meaning: 0.239, before: 0.419, after: 0.143, date: 3.077, who: 2.428, names: 0, length: 1.564, wordRank: 14.059, meaningRank: 3.095, base: -15.845 },
    read: { words: 0, cover: 0.136, phrase: 1.319, meaning: 0.081, before: 0, after: 0.149, date: 2.682, who: 2.133, names: 0, length: 0.96, wordRank: 5.105, meaningRank: 0, network: 0.354, base: -10.086 },
  },
  notes: {
    quick: { words: 1.647, cover: 1.585, phrase: 3.276, meaning: 0.307, before: 0, after: 0, date: 1.482, who: 0, names: 0, length: 0, wordRank: 18.422, meaningRank: 13.193, base: -7.638 },
    read: { words: 0.488, cover: 0.28, phrase: 1.969, meaning: 0.108, before: 0, after: 0, date: 1.051, who: 0, names: 0, length: 0, wordRank: 13.055, meaningRank: 7.744, network: 0.211, base: -4.3 },
  },
};
const SPEAKER = /^([\p{L}][\p{L}\p{N} .'-]{0,30}): /u;
const chance = (x) => 1 / (1 + Math.exp(-x));

/**
 * Runs the searches side by side, merges them by rank, scores the best and lets the network read the top ones.
 * keep(record) decides what the caller may see and is applied before anything is scored.
 */
export function rank(index, query, { keep = () => true, now = Date.now(), pool = 120, queryVec = null, vecs = null, off = [], net = null, read = 32 } = {}) {
  off ??= [];
  const n = index.docs.length;
  if (!n) return { rows: [], considered: 0 };
  const ok = index.docs.map((d) => keep(d.r));
  const allow = (list) => list.filter(([i]) => ok[i]);
  const qTerms = [...new Set(terms(query))];
  const weights = index.expand(qTerms);
  const near = new Map(weights);
  if (!off.includes('family')) for (const t of qTerms) for (const f of family(t)) if (!near.has(f) && index.post.has(f)) near.set(f, 0.3);
  const spans = findDates(query, now);
  const lists = {};

  const bm = off.includes('keyword') ? new Map() : index.bm25(near);
  lists.keyword = allow(ranked(bm));

  const cos = new Map(), far = new Map();
  let sum = 0, square = 0, count = 0;
  if (queryVec && vecs && !off.includes('semantic')) {
    const s = new Map();
    index.docs.forEach((d, i) => {
      const v = ok[i] && vecs.get(d.r.id);
      if (!v || v.length !== queryVec.length) return;
      let dot = 0;
      for (let k = 0; k < v.length; k++) dot += v[k] * queryVec[k];
      s.set(i, dot);
      sum += dot; square += dot * dot; count++;
    });
    // How far above the bank's average, so any embedding model can be plugged in.
    const mean = sum / (count || 1), dev = Math.sqrt(square / (count || 1) - mean * mean) || 1;
    for (const [i, v] of s) { cos.set(i, v); far.set(i, count > 7 ? (v - mean) / Math.max(dev, 0.02) : v * 5); }
    lists.semantic = ranked(s).filter(([, v], k) => v > 0.15 && k < pool);
  }

  // Links: records that share names with the question, then names with the best keyword hits.
  const qEnts = new Set(entities(query).map((e) => e.key));
  for (const w of words(query)) if (index.ents.has(w)) qEnts.add(w);
  const linkIdf = (e) => Math.log(1 + n / (index.ents.get(e)?.size || n));
  if (!off.includes('graph')) {
    const g = new Map();
    const spread = (e, w) => { const set = index.ents.get(e); if (set && set.size < Math.max(20, n * 0.6)) for (const i of set) g.set(i, (g.get(i) || 0) + w * linkIdf(e)); };
    for (const e of qEnts) spread(e, 1);
    lists.keyword.slice(0, 5).forEach(([i], k) => { for (const e of index.docs[i].r.entities || []) if (!qEnts.has(e)) spread(e, 0.4 / (k + 1)); });
    for (const [i, v] of g) g.set(i, v + 0.05 * (bm.get(i) || 0));
    lists.graph = allow(ranked(g));
  }

  if (spans.length && !off.includes('temporal')) {
    const t = new Map();
    index.docs.forEach((d, i) => { if (ok[i] && overlap(d.r, spans)) t.set(i, 1 + (bm.get(i) || 0)); });
    lists.temporal = ranked(t);
  }

  const W = { keyword: 1, semantic: 1, graph: 0.35, temporal: 0.8 };
  const fused = new Map();
  const why = new Map();
  for (const [name, list] of Object.entries(lists)) {
    list.slice(0, pool).forEach(([i], k) => {
      fused.set(i, (fused.get(i) || 0) + W[name] / (20 + k));
      if (!why.has(i)) why.set(i, {});
      why.get(i)[name] = k + 1;
    });
  }

  const top = ranked(fused).slice(0, pool);
  const best = lists.keyword[0]?.[1] || 1;
  const idfSum = [...weights.keys()].reduce((a, t) => a + index.idf(t), 0) || 1;
  const inTop = new Map(top.map(([i]) => [i, 0]));
  for (const t of weights.keys()) { const p = index.post.get(t) ?? []; const w = index.idf(t); for (let k = 0; k < p.length; k += 2) if (inTop.has(p[k])) inTop.set(p[k], inTop.get(p[k]) + w * Math.min(1, p[k + 1])); }
  const qw = words(query), asked = new Set(qw);
  const pairs = qw.slice(0, -1).map((w, i) => `${w} ${qw[i + 1]}`);
  const beside = (r, step) => (r.doc && r.kind === 'fact' ? index.byDoc.get(r.doc)?.get(r.seq + step)?.r : undefined);
  const near1 = (r, step) => { const o = beside(r, step); return o && ok[index.pos.get(o.id)] ? far.get(index.pos.get(o.id)) ?? 0 : 0; };
  const row = (i) => {
    const { r } = index.docs[i];
    const flat = words(r.text).join(' ');
    // In a conversation the person asked about is best matched by who speaks, not by who is spoken to, and a short line is
    // mostly small talk. A note may be as short as it likes.
    const said = SPEAKER.exec(r.text)?.[1];
    const x = {
      words: (bm.get(i) || 0) / best, cover: (inTop.get(i) ?? 0) / idfSum, phrase: pairs.length ? pairs.filter((p) => flat.includes(p)).length / pairs.length : 0,
      meaning: far.get(i) ?? 0, before: near1(r, -1), after: near1(r, 1), date: spans.length && overlap(r, spans) ? 1 : 0,
      who: said && words(said).some((w) => asked.has(w)) ? 1 : 0, names: !said && qEnts.size ? [...qEnts].filter((e) => r.entities?.includes(e)).length / qEnts.size : 0,
      length: said ? Math.log(Math.max(40, Math.min(150, r.text.length))) : 4.7, wordRank: 1 / (9 + (why.get(i)?.keyword ?? 400)), meaningRank: 1 / (9 + (why.get(i)?.semantic ?? 400)),
    };
    // What the words cannot show: where it came from, how often it was confirmed, whether it still holds.
    const known = 0.2 * Math.exp(-Math.max(0, now - r.at) / DAY / 90) + 0.1 * (r.trust ?? 0) + (r.kind === 'observation' ? 0.25 + 0.1 * Math.min(5, r.proof || 0) : 0) + (r.kind === 'knowledge' ? 0.25 : 0) - (r.supersededBy ? 2 : 0);
    const w = said ? WEIGHTS.talk : WEIGHTS.notes;
    let z = w.quick.base + known;
    for (const k of SIGNALS) z += w.quick[k] * x[k];
    return { r, i, x, w: w.read, known, z, cover: x.cover, cos: cos.get(i) || 0 };
  };
  const rows = top.map(([i]) => row(i));
  const order = (a, b) => b.z - a.z || (a.r.id < b.r.id ? -1 : 1);
  rows.sort(order);

  // The network reads the question together with each of the best candidates and the line before it.
  if (net && rows.length) {
    const first = rows.slice(0, read);
    const fit = net(first.map((h) => { const o = beside(h.r, -1); return { text: h.r.text, before: o && ok[index.pos.get(o.id)] ? o.text : undefined }; }));
    first.forEach((h, k) => {
      h.fit = chance(fit[k]);
      h.z = h.w.base + h.known + h.w.network * fit[k];
      for (const s of SIGNALS) h.z += h.w[s] * h.x[s];
    });
    first.sort(order);
    [...first].sort((a, b) => b.fit - a.fit).forEach((h, k) => { h.read = k + 1; });
    // What it did not read stays below what it did, in the order it had.
    const rest = rows.slice(read);
    const drop = Math.max(0, (rest[0]?.z ?? 0) - first.at(-1).z);
    for (const h of rest) h.z -= drop;
    rows.splice(0, first.length, ...first);
  }
  for (const h of rows) h.score = chance(h.z);
  return { rows, why, considered: fused.size, trace: { terms: Object.fromEntries(weights), dates: spans.map((s) => s.text), entities: [...qEnts], counts: Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v.length])) } };
}

/** rank(), then the best of it: no repeats, within the token budget. */
export function search(index, query, { maxTokens = 2048, limit = 50, minScore = 0, dedup = false, trace = false, ...rest } = {}) {
  const { rows, why, considered, trace: seenBy } = rank(index, query, rest);
  const { vecs } = rest;
  const hits = [];
  const seen = new Set();
  const covered = new Set();
  const kept = [];
  let tokens = 0;
  for (const h of rows) {
    if (hits.length >= limit) break;
    if (h.score < minScore) continue;
    if (covered.has(h.r.id)) continue; // already said by an observation above
    const key = fold(h.r.text);
    if (seen.has(key)) continue;
    const cost = tokenCount(h.r.text) + 12;
    if (tokens + cost > maxTokens) { if (hits.length) continue; break; }
    // Two wordings of the same thing: keep the better one
    const v = dedup && vecs?.get(h.r.id);
    if (v) { if (kept.some((o) => { let dot = 0; for (let k = 0; k < v.length; k++) dot += v[k] * o[k]; return dot > 0.96; })) continue; kept.push(v); }
    seen.add(key);
    tokens += cost;
    if (h.r.kind === 'observation') for (const s of h.r.sources) covered.add(s);
    hits.push({ record: h.r, score: Math.round(h.score * 1000) / 1000, ...(trace ? { why: { ...why.get(h.i), ...(h.read ? { network: h.read } : {}) } } : {}) });
  }
  // Is there really something here, or only the least bad of what is stored?
  const lead = rows[0];
  const fit = !lead ? 'none' : lead.read ? (lead.score >= 0.25 || lead.fit > 0.5 ? 'strong' : lead.score >= 0.05 ? 'partial' : 'weak') : lead.cover >= 0.6 || lead.score >= 0.4 ? 'strong' : lead.cover >= 0.3 || lead.score >= 0.15 ? 'partial' : 'weak';
  return { hits, tokens, fit, considered, ...(trace ? { trace: seenBy } : {}) };
}
