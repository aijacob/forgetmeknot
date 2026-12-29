// Session retrieval on LongMemEval-S (Wu et al., 2024). No outside model is used.
// Question: is the session that holds the answer among the first five or ten that search returns?
// The 30 questions with no answer in the data are left out, and so are the 94 the ranking learned from. 376 count.
// This is retrieval, NOT the question-answering accuracy other memory tools publish. Do not compare the two.
// usage: node bench/longmemeval.mjs longmemeval_s_cleaned.json [every nth question]
import { longmem } from './data.mjs';
import { meaning } from '../src/meaning.js';
import { rerank } from '../src/rerank.js';
import { Index, search } from '../src/search.js';

const [file, every = 1] = process.argv.slice(2);
if (!file) { console.error('Get longmemeval_s_cleaned.json from huggingface.co/datasets/xiaowu0162/longmemeval-cleaned and give its path.'); process.exit(1); }
const learned = new Set(longmem(file).filter((_, i) => i % 5 === 0).slice(0, 100).map((q) => q.text));
const sum = {};
let n = 0;
for (const q of longmem(file).filter((x) => !learned.has(x.text)).filter((_, i) => i % +every === 0)) {
  n++;
  const recs = q.records, index = new Index(recs), vecs = new Map(recs.map((r) => [r.id, meaning(r.text)]));
  const base = { maxTokens: 1e9, limit: 150, pool: 200, now: q.now }, full = { ...base, queryVec: meaning(q.text), vecs };
  for (const [name, o] of [['words only', base], ['no network', full], ['full', { ...full, net: (t) => rerank(q.text, t) }]]) {
    const hits = search(index, q.text, o).hits, order = [...new Set(hits.map((h) => h.record.sid))];
    const s = (sum[name] ??= { any1: 0, any5: 0, all5: 0, any10: 0, all10: 0, turn5: 0 });
    for (const k of [1, 5, 10]) { const top = new Set(order.slice(0, k)); const hit = [...q.gold].filter((x) => top.has(x)).length; s[`any${k}`] += hit > 0; if (k > 1) s[`all${k}`] += hit === q.gold.size; }
    s.turn5 += hits.slice(0, 5).some((h) => h.record.answer);
  }
}
console.log(`questions ${n}`);
for (const [name, s] of Object.entries(sum)) console.log(name.padEnd(11), Object.entries(s).map(([k, v]) => `${k} ${(100 * v / n).toFixed(1)}`).join('   '));
process.exit(0);
