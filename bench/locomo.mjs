// Evidence recall on LoCoMo (Maharana et al., 2024). No outside model is used.
// Question: of the conversation turns the dataset marks as evidence, how many does recall() return?
// This is NOT the question-answering accuracy other memory tools publish. Do not compare the two.
// The dataset is CC BY-NC 4.0 and is downloaded, not shipped.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Forgetmeknot } from '../src/index.js';
import { sha256 } from '../src/crypto.js';

const URL = 'https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json';
const file = process.argv[2] ?? path.join(os.tmpdir(), 'locomo10.json');
if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(await (await fetch(URL)).arrayBuffer()));
const raw = fs.readFileSync(file);
const data = JSON.parse(raw);
const MON = 'January February March April May June July August September October November December'.split(' ');
const when = (s) => { const m = /(\d+):(\d+) (am|pm) on (\d+) (\w+), (\d+)/.exec(s); return Date.UTC(+m[6], MON.indexOf(m[5]), +m[4], (+m[1] % 12) + (m[3] === 'pm' ? 12 : 0), +m[2]); };
const CAT = { 1: 'multi-hop', 2: 'temporal', 3: 'open-domain', 4: 'single-hop' };
const variants = {
  full: {}, 'no network': { off: ['network'] }, 'words only': { off: ['network', 'semantic', 'family', 'graph', 'temporal'] },
};
const K = [5, 10, 20];
const sum = {};
const lat = [];
let ingest = 0, turns = 0, questions = 0;
for (const conv of data) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-bench-'));
  const m = new Forgetmeknot({ dirs: { data: path.join(home, 'd'), config: path.join(home, 'c') }, env: {} });
  const c = conv.conversation;
  const dia = new Map();
  let end = 0;
  const t0 = performance.now();
  for (let s = 1; c[`session_${s}`]; s++) {
    const at = when(c[`session_${s}_date_time`]);
    end = Math.max(end, at);
    for (const t of c[`session_${s}`]) {
      const r = await m.retain('b', { content: `${t.speaker}: ${t.text}${t.blip_caption ? ` [photo: ${t.blip_caption}]` : ''}`, source: 'user', documentId: `s${s}`, updateMode: 'append', timestamp: at });
      for (const id of r.ids) dia.set(id, t.dia_id);
      turns++;
    }
  }
  ingest += performance.now() - t0;
  for (const q of conv.qa) {
    if (!CAT[q.category]) continue;
    const gold = new Set((q.evidence ?? []).flatMap((e) => e.match(/D\d+:\d+/g) ?? []));
    if (!gold.size) continue;
    questions++;
    for (const [name, opts] of Object.entries(variants)) {
      const t = performance.now();
      const r = await m.recall('b', q.question, { maxTokens: 20000, limit: 20, types: ['world', 'experience'], now: end + 864e5, quiet: true, ...opts });
      if (name === 'full') lat.push(performance.now() - t);
      for (const k of K) {
        const got = new Set(r.memories.slice(0, k).map((x) => dia.get(x.id)));
        const rec = [...gold].filter((g) => got.has(g)).length / gold.size;
        for (const cat of [CAT[q.category], 'all']) { const key = `${name}|${cat}|${k}`; (sum[key] ??= [0, 0]); sum[key][0] += rec; sum[key][1]++; }
      }
    }
  }
  m.close();
  fs.rmSync(home, { recursive: true, force: true });
}
lat.sort((a, b) => a - b);
console.log(`dataset sha256 ${sha256(raw).slice(0, 16)}  conversations ${data.length}  turns ${turns}  questions ${questions}`);
console.log(`ingest ${(ingest / turns).toFixed(1)} ms per turn   recall p50 ${lat[lat.length >> 1].toFixed(1)} ms  p95 ${lat[Math.floor(lat.length * 0.95)].toFixed(1)} ms   model calls 0   cost $0`);
for (const name of Object.keys(variants)) for (const cat of ['all', ...Object.values(CAT)]) {
  console.log(`${name.padEnd(14)} ${cat.padEnd(12)} n=${String(sum[`${name}|${cat}|5`][1]).padEnd(5)} ${K.map((k) => `R@${k} ${(100 * sum[`${name}|${cat}|${k}`][0] / sum[`${name}|${cat}|${k}`][1]).toFixed(1)}`).join('   ')}`);
}
