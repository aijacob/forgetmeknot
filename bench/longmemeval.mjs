// Session retrieval on LongMemEval-S (Wu et al., 2024). No outside model is used.
// Question: is the session that holds the answer among the first five or ten that search returns?
// The 30 questions with no answer in the data are left out, so 470 of 500 count.
// This is retrieval, NOT the question-answering accuracy other memory tools publish. Do not compare the two.
// usage: node bench/longmemeval.mjs longmemeval_s_cleaned.json [part] [parts]
import fs from 'node:fs';
import { meaning } from '../src/meaning.js';
import { rerank } from '../src/rerank.js';
import { Index, search } from '../src/search.js';
import { chunks, entities } from '../src/text.js';

const [file, part = 0, parts = 1] = process.argv.slice(2);
if (!file) { console.error('Get longmemeval_s_cleaned.json from huggingface.co/datasets/xiaowu0162/longmemeval-cleaned and give its path.'); process.exit(1); }
const data = JSON.parse(fs.readFileSync(file)).filter((_, i) => i % +parts === +part);
const when = (s) => { const m = /(\d+)\/(\d+)\/(\d+).*?(\d+):(\d+)/.exec(s); return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]); };
const sum = {};
let n = 0;
for (const d of data) {
  if (d.question_id.endsWith('_abs')) continue;
  n++;
  const recs = [];
  d.haystack_sessions.forEach((ss, si) => { const at = when(d.haystack_dates[si]); let seq = 0; for (const t of ss) for (const c of chunks(t.content, 900)) recs.push({ id: String(recs.length), sid: d.haystack_session_ids[si], kind: 'fact', text: c, at, doc: `s${si}`, seq: seq++, trust: t.role === 'user' ? 3 : 2, entities: entities(c).map((e) => e.key), dates: [] }); });
  const index = new Index(recs), vecs = new Map(recs.map((r) => [r.id, meaning(r.text)])), gold = new Set(d.answer_session_ids);
  const base = { maxTokens: 1e9, limit: 150, pool: 200, now: when(d.question_date) }, full = { ...base, queryVec: meaning(d.question), vecs };
  for (const [name, o] of [['words only', base], ['words and meaning', full], ['with the network', { ...full, net: (t) => rerank(d.question, t) }]]) {
    const order = [...new Set(search(index, d.question, o).hits.map((h) => h.record.sid))];
    const s = (sum[name] ??= { any5: 0, all5: 0, any10: 0, all10: 0 });
    for (const k of [5, 10]) { const top = new Set(order.slice(0, k)); const hit = [...gold].filter((x) => top.has(x)).length; s[`any${k}`] += hit > 0; s[`all${k}`] += hit === gold.size; }
  }
}
console.log(JSON.stringify({ n, sum }));
