// In-memory search over one bank: keywords (BM25), meaning (embeddings, when configured), links and time.
import { family } from './family.js';
import { entities, fold, terms, tokenCount, words } from './text.js';
import { findDates } from './time.js';

const B = 0.6, K1 = 1.2;
const DAY = 864e5;
const COS = 0.2;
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

/**
 * Runs the searches side by side, merges them by rank, reranks the best and trims to a token budget.
 * keep(record) decides what the caller may see and is applied before anything is scored.
 */
export function search(index, query, { keep = () => true, now = Date.now(), pool = 120, maxTokens = 2048, limit = 50, queryVec = null, vecs = null, trace = false, off = [], minScore = 0, net = null, dedup = false } = {}) {
  off ??= [];
  const n = index.docs.length;
  if (!n) return { hits: [], tokens: 0, considered: 0 };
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

  if (queryVec && vecs && !off.includes('semantic')) {
    const s = new Map();
    index.docs.forEach((d, i) => {
      const v = ok[i] && vecs.get(d.r.id);
      if (!v || v.length !== queryVec.length) return;
      let dot = 0;
      for (let k = 0; k < v.length; k++) dot += v[k] * queryVec[k];
      if (dot > 0.15) s.set(i, dot);
    });
    lists.semantic = ranked(s);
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

  // Rerank on what a rank alone cannot show: how much of the question is covered, word order, time, evidence.
  const top = ranked(fused).slice(0, pool);
  const best = lists.keyword[0]?.[1] || 1;
  const cos = new Map(lists.semantic ?? []);
  const cmax = Math.max(0.3, lists.semantic?.[0]?.[1] || 0);
  const fmax = top[0]?.[1] || 1;
  const idfSum = [...weights.keys()].reduce((a, t) => a + index.idf(t), 0) || 1;
  const inTop = new Map(top.map(([i]) => [i, 0]));
  for (const t of weights.keys()) { const p = index.post.get(t) ?? []; const w = index.idf(t); for (let k = 0; k < p.length; k += 2) if (inTop.has(p[k])) inTop.set(p[k], inTop.get(p[k]) + w * Math.min(1, p[k + 1])); }
  const qw = words(query);
  const pairs = qw.slice(0, -1).map((w, i) => `${w} ${qw[i + 1]}`);
  const rows = top.map(([i, f]) => {
    const d = index.docs[i];
    const cover = inTop.get(i);
    const flat = words(d.r.text).join(' ');
    const phrase = pairs.length ? pairs.filter((p) => flat.includes(p)).length / pairs.length : 0;
    const names = qEnts.size ? [...qEnts].filter((e) => d.r.entities?.includes(e)).length / qEnts.size : 0;
    const age = Math.max(0, now - d.r.at) / DAY;
    const score = 0.45 * (f / fmax) + 0.35 * ((bm.get(i) || 0) / best) + 0.3 * (cover / idfSum) + 0.15 * phrase + 0.1 * names + COS * ((cos.get(i) || 0) / cmax)
      + (spans.length && overlap(d.r, spans) ? 0.2 : 0) + 0.04 * Math.exp(-age / 90) + 0.02 * (d.r.trust ?? 0)
      + (d.r.kind === 'observation' ? 0.05 + 0.02 * Math.min(5, d.r.proof || 0) : 0) + (d.r.kind === 'knowledge' ? 0.05 : 0) - (d.r.supersededBy ? 0.25 : 0);
    const known = (spans.length && overlap(d.r, spans) ? 0.2 : 0) - (d.r.supersededBy ? 0.25 : 0);
    return { r: d.r, score, i, known, cover: cover / idfSum, cos: cos.get(i) || 0 };
  }).sort((a, b) => b.score - a.score || (a.r.id < b.r.id ? -1 : 1));

  // The network reads the question together with each of the 20 best candidates and nudges the order.
  if (net && rows.length > 1) {
    const head = rows.slice(0, 20), top1 = head[0].score || 1;
    const fit = net(head.map((h) => h.r.text));
    // The network's raw scores only mean something next to each other, so they are stretched over this list,
    // but never so far that a tiny difference decides. It also cannot know what is outdated or which date was meant.
    const lo = Math.min(...fit), span = Math.max(6, Math.max(...fit) - lo);
    head.forEach((h, k) => { h.fit = 1 / (1 + Math.exp(-fit[k])); h.score = ((h.score / top1) * 4 + (fit[k] - lo) / span) / 5 * top1 + (h.known ?? 0) * 0.5; });
    [...head].sort((a, b) => b.fit - a.fit).forEach((h, k) => { h.read = k + 1; });
    head.sort((a, b) => b.score - a.score || (a.r.id < b.r.id ? -1 : 1));
    rows.splice(0, head.length, ...head);
  }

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
  const fit = !lead ? 'none' : lead.cover >= 0.6 || lead.cos >= 0.55 || lead.fit > 0.5 ? 'strong' : lead.cover >= 0.3 || lead.cos >= 0.35 ? 'partial' : 'weak';
  return { hits, tokens, fit, considered: fused.size, ...(trace ? { trace: { terms: Object.fromEntries(weights), dates: spans.map((s) => s.text), entities: [...qEnts], counts: Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v.length])) } } : {}) };
}
