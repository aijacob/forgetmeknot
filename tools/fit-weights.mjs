// Finds what each search signal is worth, from questions whose answers are marked. Not needed to use the package.
//   node tools/fit-weights.mjs locomo10.json longmemeval_s_cleaned.json scifact-train.json
// Learns from LoCoMo conversations 1 to 5, 94 LongMemEval questions and 162 training questions of SciFact, so it knows chats,
// sessions and documents. The published held-out scores use the other questions, and one set it never saw at all.
// scifact-train.json: { docs: [[id, text]], qs: [[question, { id: 1 }]] }
import fs from 'node:fs';
import { rank, Index } from '../src/search.js';
import { locomo, longmem } from '../bench/data.mjs';
import { meaning } from '../src/meaning.js';
import { rerank } from '../src/rerank.js';
import { entities } from '../src/text.js';

const [a, b, docs, cache] = process.argv.slice(2);
const memo = cache && fs.existsSync(cache) ? new Map(JSON.parse(fs.readFileSync(cache))) : new Map();
const read = (q) => (items) => { const key = items.map((t) => `${q}|${t.before ?? ''}|${t.text}`), miss = items.filter((_, i) => !memo.has(key[i])); const s = miss.length ? rerank(q, miss) : []; let k = 0; return items.map((_, i) => { if (!memo.has(key[i])) memo.set(key[i], s[k++]); return memo.get(key[i]); }); };
const names = ['words', 'cover', 'phrase', 'meaning', 'before', 'after', 'date', 'who', 'names', 'length', 'wordRank', 'meaningRank'];
const sets = [];
const collect = (index, vecs, q, isGold, now, weight) => {
  let fit;
  const net = (items) => (fit = read(q)(items));
  const seen = [];
  const { rows } = rank(index, q, { queryVec: meaning(q), vecs, now, net: (items) => { seen.push(...items); return net(items); }, read: 40 });
  const list = rows.slice(0, 40).map((h) => ({ x: [...names.map((n) => h.x[n]), Math.log(h.fit / (1 - h.fit))], y: isGold(h.r) ? 1 : 0 }));
  if (fit && list.some((r) => r.y)) sets.push({ list, weight });
};
for (const c of (await locomo(a)).slice(0, 5)) { const index = new Index(c.records), vecs = new Map(c.records.map((r) => [r.id, meaning(r.text)])); for (const q of c.questions) collect(index, vecs, q.text, (r) => q.gold.has(r.dia), c.now, 1); }
const n1 = sets.length;
for (const q of longmem(b).filter((_, i) => i % 5 === 0).slice(0, 100)) collect(new Index(q.records), new Map(q.records.map((r) => [r.id, meaning(r.text)])), q.text, (r) => r.answer, q.now, 1);
const n2 = sets.length - n1;
{
  const { docs: d, qs } = JSON.parse(fs.readFileSync(docs)), recs = d.map(([id, text]) => ({ id, kind: 'fact', text, at: 0, trust: 2, entities: entities(text).map((e) => e.key), dates: [] }));
  const index = new Index(recs), vecs = new Map(recs.map((r) => [r.id, meaning(r.text)]));
  for (const [q, gold] of qs) collect(index, vecs, q, (r) => Boolean(gold[r.id]), 1, 1);
}
const n3 = sets.length - n1 - n2;
console.log(`${n1} + ${n2} + ${n3} questions`);
if (cache) fs.writeFileSync(cache, JSON.stringify([...memo]));

// Softmax over each question's candidates, with no signal allowed to count against a memory, then a straight line that turns the total into a chance.
function fit(cols) {
  const all = sets.filter((s) => s.weight).flatMap((s) => s.list), sd = cols.map((c) => { const m = all.reduce((t, r) => t + r.x[c], 0) / all.length; return Math.sqrt(all.reduce((t, r) => t + (r.x[c] - m) ** 2, 0) / all.length) || 1; });
  const w = cols.map(() => 0), m = cols.map(() => 0), v = cols.map(() => 0);
  for (let t = 1; t <= 600; t++) {
    const g = w.map((x) => 2e-3 * x);
    for (const { list, weight } of sets) {
      if (!weight) continue;
      const z = list.map((r) => cols.reduce((s, c, k) => s + (w[k] * r.x[c]) / sd[k], 0)), top = Math.max(...z), e = z.map((x) => Math.exp(x - top)), sum = e.reduce((p, q) => p + q, 0), pos = list.reduce((p, r) => p + r.y, 0);
      list.forEach((r, i) => { const d = weight * (e[i] / sum - r.y / pos); cols.forEach((c, k) => { g[k] += (d * r.x[c]) / sd[k]; }); });
    }
    for (let k = 0; k < w.length; k++) { m[k] = 0.9 * m[k] + 0.1 * g[k]; v[k] = 0.999 * v[k] + 0.001 * g[k] ** 2; w[k] -= (0.05 * (m[k] / (1 - 0.9 ** t))) / (Math.sqrt(v[k] / (1 - 0.999 ** t)) + 1e-9); w[k] = Math.max(0, w[k]); }
  }
  const raw = w.map((x, k) => x / sd[k]);
  const pts = sets.filter((s) => s.weight).flatMap(({ list, weight }) => list.map((r) => [cols.reduce((s, c, k) => s + raw[k] * r.x[c], 0), r.y, weight]));
  const loss = (A, B) => pts.reduce((s, [z, y, h]) => { const t = A * z + B; return s + h * (Math.log1p(Math.exp(-Math.abs(t))) + Math.max(t, 0) - y * t); }, 0);
  let A = 0, B = 0;
  for (let t = 0; t < 40; t++) {
    let ga = 0, gb = 0, haa = 1e-9, hab = 0, hbb = 1e-9;
    for (const [z, y, weight] of pts) { const p = 1 / (1 + Math.exp(-(A * z + B))), d = weight * (p - y), h = weight * p * (1 - p); ga += d * z; gb += d; haa += h * z * z; hab += h * z; hbb += h; }
    const det = haa * hbb - hab * hab, da = (hbb * ga - hab * gb) / det, db = (haa * gb - hab * ga) / det, was = loss(A, B);
    let step = 1;
    while (step > 1e-6 && loss(A - step * da, B - step * db) > was) step /= 2;
    A -= step * da; B -= step * db;
  }
  return [...raw.map((x) => x * A), B];
}
const show = (cols, w) => `{ ${cols.map((c, k) => `${[...names, 'network'][c]}: ${+w[k].toFixed(3)}`).join(', ')}, base: ${+w.at(-1).toFixed(3)} }`;
const quick = names.map((_, i) => i), full = [...quick, names.length];
const print = (name, share) => {
  sets.forEach((s, i) => { s.weight = share[i < n1 ? 0 : i < n1 + n2 ? 1 : 2]; });
  console.log(`  ${name}: {\n    quick: ${show(quick, fit(quick))},\n    read: ${show(full, fit(full))},\n  },`);
};
print('talk', [1 / n1, 0, 0]);
print('notes', [0, 0.5 / n2, 0.5 / n3]);
