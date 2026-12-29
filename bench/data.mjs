// Reads the two public test sets. Both are downloaded by you and never shipped.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Forgetmeknot } from '../src/index.js';
import { chunks, entities } from '../src/text.js';

const LOCOMO = 'https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json';
const MON = 'January February March April May June July August September October November December'.split(' ');
const time = (s) => { const m = /(\d+):(\d+) (am|pm) on (\d+) (\w+), (\d+)/.exec(s); return Date.UTC(+m[6], MON.indexOf(m[5]), +m[4], (+m[1] % 12) + (m[3] === 'pm' ? 12 : 0), +m[2]); };
const CAT = { 1: 'multi-hop', 2: 'temporal', 3: 'open-domain', 4: 'single-hop' };

/** Saves every conversation through the real engine. open: true keeps it open for recall(). */
export async function locomo(file = path.join(os.tmpdir(), 'locomo10.json'), { open = false } = {}) {
  if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(await (await fetch(LOCOMO)).arrayBuffer()));
  const out = [];
  for (const conv of JSON.parse(fs.readFileSync(file))) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'knot-bench-'));
    const m = new Forgetmeknot({ dirs: { data: path.join(home, 'd'), config: path.join(home, 'c') }, env: {} });
    const c = conv.conversation, dia = new Map();
    let end = 0, turns = 0;
    const t0 = performance.now();
    for (let s = 1; c[`session_${s}`]; s++) {
      const at = time(c[`session_${s}_date_time`]);
      end = Math.max(end, at);
      for (const t of c[`session_${s}`]) {
        const r = await m.retain('b', { content: `${t.speaker}: ${t.text}${t.blip_caption ? ` [photo: ${t.blip_caption}]` : ''}`, source: 'user', documentId: `s${s}`, updateMode: 'append', timestamp: at });
        for (const id of r.ids) dia.set(id, t.dia_id);
        turns++;
      }
    }
    const ms = performance.now() - t0;
    const records = [...m.need('b').records.values()].filter((r) => r.text && r.kind === 'fact' && r.state === 'active').map((r) => ({ ...r, dia: dia.get(r.id) }));
    const questions = conv.qa.filter((q) => CAT[q.category]).map((q) => ({ text: q.question, cat: CAT[q.category], gold: new Set((q.evidence ?? []).flatMap((e) => e.match(/D\d+:\d+/g) ?? [])) })).filter((q) => q.gold.size);
    const close = () => { m.close(); fs.rmSync(home, { recursive: true, force: true }); };
    if (!open) close();
    out.push({ records, questions, dia, now: end + 864e5, turns, ms, ...(open ? { memory: m, close } : {}) });
  }
  return out;
}

/** The 470 LongMemEval-S questions that have an answer in their conversations. */
export function longmem(file) {
  const when = (s) => { const m = /(\d+)\/(\d+)\/(\d+).*?(\d+):(\d+)/.exec(s); return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]); };
  return JSON.parse(fs.readFileSync(file)).filter((d) => !d.question_id.endsWith('_abs')).map((d) => ({
    text: d.question, now: when(d.question_date), gold: new Set(d.answer_session_ids),
    get records() {
      const recs = [];
      d.haystack_sessions.forEach((ss, si) => { const at = when(d.haystack_dates[si]); let seq = 0; for (const t of ss) for (const c of chunks(t.content, 900)) recs.push({ id: String(recs.length), sid: d.haystack_session_ids[si], answer: Boolean(t.has_answer), kind: 'fact', text: c, at, doc: `s${si}`, seq: seq++, trust: t.role === 'user' ? 3 : 2, entities: entities(c).map((e) => e.key), dates: [] }); });
      Object.defineProperty(this, 'records', { value: recs });
      return recs;
    },
  }));
}
