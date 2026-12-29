// Evidence recall on LoCoMo (Maharana et al., 2024). No outside model is used.
// Question: of the conversation turns the dataset marks as evidence, how many does recall() return?
// This is NOT the question-answering accuracy other memory tools publish. Do not compare the two.
// The ranking was fitted on conversations 1 to 5 (tools/fit-weights.mjs), so 6 to 10 are the honest score.
// The dataset is CC BY-NC 4.0 and is downloaded, not shipped.
import { locomo } from './data.mjs';

const variants = { full: {}, 'no network': { off: ['network'] }, 'words only': { off: ['network', 'semantic', 'family', 'graph', 'temporal'] } };
const K = [5, 10, 20], sum = {}, lat = [];
const data = await locomo(process.argv[2], { open: true });
let wrong = 0, right = 0, asked = 0;
for (const [i, c] of data.entries()) {
  for (const [n, q] of c.questions.entries()) {
    for (const [name, opts] of Object.entries(variants)) {
      const t = performance.now();
      const r = await c.memory.recall('b', q.text, { maxTokens: 20000, limit: 20, types: ['world', 'experience'], now: c.now, quiet: true, ...opts });
      if (name === 'full') lat.push(performance.now() - t);
      for (const k of K) {
        const got = new Set(r.memories.slice(0, k).map((x) => c.dia.get(x.id)));
        const rec = [...q.gold].filter((g) => got.has(g)).length / q.gold.size;
        for (const set of i < 5 ? ['all'] : ['all', 'held out']) for (const cat of ['every kind', q.cat]) { const s = (sum[`${name}|${set}|${cat}|${k}`] ??= [0, 0]); s[0] += rec; s[1]++; }
      }
    }
    // The same question put to somebody else's memory: would an agent be handed a note it should not get?
    if (i >= 5 && n % 4 === 0) {
      const other = data[i === 9 ? 5 : i + 1], ask = (m) => m.recall('b', q.text, { maxTokens: 900, limit: 9, read: 10, now: c.now, quiet: true }).then((r) => r.memories.some((x) => x.score >= 0.05));
      asked++; if (await ask(other.memory)) wrong++; if (await ask(c.memory)) right++;
    }
  }
}
lat.sort((a, b) => a - b);
const turns = data.reduce((n, c) => n + c.turns, 0);
console.log(`turns ${turns}   saving ${(data.reduce((n, c) => n + c.ms, 0) / turns).toFixed(1)} ms each   recall p50 ${lat[lat.length >> 1].toFixed(0)} ms  p95 ${lat[Math.floor(lat.length * 0.95)].toFixed(0)} ms   model calls 0`);
console.log(`notes offered: ${(100 * right / asked).toFixed(1)}% of questions about this memory, ${(100 * wrong / asked).toFixed(1)}% of questions about another one (${asked} asked)`);
for (const [key, [, n]] of Object.entries(sum)) { const [name, set, cat, k] = key.split('|'); if (k !== '5') continue; console.log(`${name.padEnd(11)} ${set.padEnd(9)} ${cat.padEnd(12)} n=${String(n).padEnd(5)} ${K.map((x) => { const s = sum[`${name}|${set}|${cat}|${x}`]; return `R@${x} ${(100 * s[0] / s[1]).toFixed(1)}`; }).join('   ')}`); }
for (const c of data) c.close();
process.exit(0);
