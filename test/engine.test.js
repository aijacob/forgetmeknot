import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fresh } from './helpers.js';
import { findDates, isoDay } from '../src/time.js';
import { chunks, entities, terms } from '../src/text.js';
import { wrapAnthropic, wrapOpenAI } from '../src/wrap.js';

const user = (content, o = {}) => ({ content, source: 'user', ...o });

test('retain and recall find the right memory', async () => {
  const { m, done } = fresh();
  await m.retain('b', user('Alice prefers short answers with code first.'));
  await m.retain('b', user('The cafe opens at eight on Sundays.'));
  const r = await m.recall('b', 'how does alice like her answers?');
  assert.match(r.memories[0].text, /Alice/);
  m.close(); done();
});

test('recall survives typos and handles Arabic, Chinese and accents', async () => {
  const { m, done } = fresh();
  await m.retain('b', user('Billing uses PostgreSQL with partial indexes.'));
  await m.retain('b', user('الاجتماع مع المكتبة يوم الثلاثاء في دبي'));
  await m.retain('b', user('张伟喜欢喝绿茶'));
  await m.retain('b', user('Le café de Zoë ferme à midi.'));
  assert.match((await m.recall('b', 'postgress')).memories[0].text, /PostgreSQL/);
  assert.match((await m.recall('b', 'متى اجتماع المكتبه')).memories[0].text, /الاجتماع/);
  assert.match((await m.recall('b', '绿茶')).memories[0].text, /张伟/);
  assert.match((await m.recall('b', 'cafe zoe')).memories[0].text, /Zoë/);
  m.close(); done();
});

test('dates in a question find memories from that time', async () => {
  const { m, done } = fresh();
  await m.retain('b', user('Team lunch at the harbour.', { timestamp: '2026-06-12' }));
  await m.retain('b', user('Team lunch at the airport.', { timestamp: '2026-09-02' }));
  const r = await m.recall('b', 'team lunch in June', { now: '2026-12-29' });
  assert.match(r.memories[0].text, /harbour/);
  m.close(); done();
});

test('dates parse', () => {
  const now = Date.UTC(2026, 11, 29);
  const first = (t) => isoDay(findDates(t, now)[0].start);
  assert.equal(first('on 7 May 2023'), '2023-05-07');
  assert.equal(first('yesterday'), '2026-12-28');
  assert.equal(first('last Friday'), '2026-12-25');
  assert.equal(first('in June'), '2026-06-01');
  assert.equal(first('two months ago'), '2026-10-01');
  assert.equal(findDates('you may march on', now).length, 0);
});

test('repeated facts become one belief with proof, and a change keeps its history', async () => {
  const { m, done } = fresh();
  await m.retain('b', user('The billing service runs on port 4000.', { timestamp: '2026-01-01' }));
  await m.retain('b', user('Our billing service runs on port 4000 in production.', { timestamp: '2026-02-01' }));
  let o = m.list('b', { type: 'observation' }).items[0];
  assert.equal(o.proof, 2);
  await m.retain('b', user('Our billing service runs on port 5000 in production.', { timestamp: '2026-03-01' }));
  o = m.get('b', m.list('b', { type: 'observation' }).items[0].id);
  assert.match(o.text, /5000/);
  assert.match(o.history.at(-1).text, /4000/);
  assert.match((await m.recall('b', 'billing port')).memories[0].text, /5000/);
  assert.ok(m.list('b', { type: 'world' }).items.filter((x) => /4000/.test(x.text)).every((x) => x.outdated));
  m.close(); done();
});

test('different facts are not merged', async () => {
  const { m, done } = fresh();
  await m.retain('b', user('Alice drinks tea in the morning.'));
  await m.retain('b', user('Alice drinks coffee in the evening.'));
  await m.retain('b', user('The API returns JSON.'));
  assert.equal(m.list('b', { type: 'observation' }).total, 0);
  m.close(); done();
});

test('documents replace, append and skip duplicates', async () => {
  const { m, done } = fresh();
  await m.retain('b', user('Version one of the plan.', { documentId: 'plan' }));
  await m.retain('b', user('Version two of the plan.', { documentId: 'plan' }));
  assert.equal(m.list('b').total, 1);
  await m.retain('b', user('An extra line about budget.', { documentId: 'plan', updateMode: 'append' }));
  assert.equal(m.list('b').total, 2);
  assert.equal((await m.retain('b', user('An extra line about budget.', { documentId: 'plan', updateMode: 'append' }))).duplicates, 1);
  m.close(); done();
});

test('token budget, tags, types and time filters hold', async () => {
  const { m, done } = fresh();
  for (let i = 0; i < 40; i++) await m.retain('b', user(`Deploy note ${i}: the harbour server number ${i} was restarted by the night crew.`, { tags: [i % 2 ? 'odd' : 'even'], timestamp: Date.UTC(2026, 0, i + 1) }));
  const r = await m.recall('b', 'harbour server restarted', { maxTokens: 120 });
  assert.ok(r.tokens <= 120 && r.memories.length > 0);
  assert.ok((await m.recall('b', 'harbour server', { tags: ['odd'], types: ['world'] })).memories.every((x) => x.tags.includes('odd')));
  assert.ok((await m.recall('b', 'harbour server', { tags: ['odd'], tagsMatch: 'none', types: ['world'] })).memories.every((x) => !x.tags.includes('odd')));
  assert.ok((await m.recall('b', 'harbour server', { since: '2026-02-01' })).memories.every((x) => x.date >= '2026-02-01'));
  m.close(); done();
});

test('embeddings are used when set up, and a broken embedder does not break recall', async () => {
  const vec = (t) => (/car|automobile|vehicle/i.test(t) ? [1, 0, 0.1] : [0, 1, 0.1]);
  const { m, done } = fresh({ embedder: async (ts) => ts.map((t) => Float32Array.from(vec(t))) });
  await m.retain('b', user('Sam bought a new automobile.'));
  await m.retain('b', user('Sam planted tomatoes.'));
  assert.match((await m.recall('b', 'vehicle')).memories[0].text, /automobile/);
  m.embed = async () => { throw new Error('down'); };
  assert.match((await m.recall('b', 'tomatoes')).memories[0].text, /tomatoes/);
  m.close(); done();
});

test('reflect works without a model and with one, and drops invented citations', async () => {
  const a = fresh();
  await a.m.retain('b', user('We chose Redis because sessions got too large.'));
  const r = await a.m.reflect('b', 'why redis');
  assert.equal(r.model, false);
  assert.equal(r.evidence.facts.length, 1);
  a.m.close(); a.done();
  const b = fresh({ llm: async (s, u) => (/extract/.test(s) ? { facts: [] } : { answer: 'Because of size.', citations: [/"id":"([0-9a-f]+)"/.exec(u)[1], 'made-up'], confidence: 0.9 }) });
  await b.m.retain('b', user('We chose Redis because sessions got too large.'));
  const x = await b.m.reflect('b', 'why redis');
  assert.equal(x.citations.length, 1);
  assert.equal(x.trust, 'user');
  b.m.close(); b.done();
});

test('model extraction is used, and falls back when the model misbehaves', async () => {
  const long = 'Bob told us on the call that the launch moved. '.repeat(8);
  const a = fresh({ llm: async () => ({ facts: [{ text: 'The launch moved to 3 March 2027.', type: 'world', entities: ['launch'] }] }) });
  assert.equal((await a.m.retain('b', user(long))).model, true);
  a.m.close(); a.done();
  const b = fresh({ llm: async () => 'garbage' });
  const r = await b.m.retain('b', user(long));
  assert.equal(r.model, false);
  assert.ok(r.stored >= 1);
  b.m.close(); b.done();
});

test('pages build themselves, stay current and can be written by hand', async () => {
  const { m, done } = fresh();
  m.createBank('b', { template: 'coding' });
  await m.retain('b', user('We decided to use Redis for the cart.'));
  assert.match((await m.getPage('b', 'Decisions')).text, /Redis/);
  await m.retain('b', user('We decided to drop IE11 support.'));
  assert.match((await m.getPage('b', 'Decisions')).text, /IE11/);
  m.setPage('b', 'Notes/Team', { pinned: 'Ask Sam about billing.' });
  assert.equal((await m.getPage('b', 'Notes/Team')).text, 'Ask Sam about billing.');
  m.close(); done();
});

test('documents are searchable and count as knowledge', async () => {
  const { m, done } = fresh();
  await m.addKnowledge('b', { title: 'Handbook', text: '# Leave\nStaff get 30 days of leave.\n\n# Travel\nBook flights two weeks ahead.' });
  const r = await m.recall('b', 'how many days of leave');
  assert.equal(r.memories[0].type, 'knowledge');
  assert.match(r.memories[0].context, /Leave/);
  assert.equal(m.listKnowledge('b')[0].passages, 2);
  m.close(); done();
});

test('banks: templates, clone, export, import, retention, delete', async () => {
  const { m, done } = fresh();
  m.createBank('a', { template: 'personal', disposition: { skepticism: 5 } });
  await m.retain('a', user('Mira likes jasmine tea.', { tags: ['tea'] }));
  await m.addKnowledge('a', { title: 'Doc', text: 'The gate code changes monthly.' });
  await m.cloneBank('a', 'copy');
  assert.match((await m.recall('copy', 'jasmine')).memories[0].text, /Mira/);
  assert.equal(m.stats('copy').knowledge, 1);
  const file = m.exportBank('a', { passphrase: 'a long enough phrase' });
  assert.ok(!file.includes('jasmine'));
  await m.importBank(file, { name: 'back', passphrase: 'a long enough phrase' });
  assert.equal((await m.recall('back', 'jasmine')).memories[0].source, 'repo'); // capped
  await assert.rejects(m.importBank(file, { name: 'x', passphrase: 'the wrong passphrase' }), /integrity/);
  assert.equal(m.deleteBank('copy'), true);
  assert.equal(m.listBanks().length, 2);
  m.close(); done();
});

test('two processes see each other\'s writes', async () => {
  const f = fresh();
  const n = f.open();
  await f.m.retain('b', user('First process wrote this line.'));
  assert.equal((await n.recall('b', 'first process')).memories.length, 1);
  await n.retain('b', user('Second process added another sentence.'));
  assert.equal((await f.m.recall('b', 'second process added')).memories[0].text, 'Second process added another sentence.');
  assert.equal(f.m.store.verify().ok, true);
  f.m.close(); n.close(); f.done();
});

test('client wrappers add notes and save the exchange', async () => {
  const { m, done } = fresh();
  await m.retain('b', user('The customer runs version 9 on Windows.'));
  let seen;
  const oa = wrapOpenAI({ chat: { completions: { create: async (b) => { seen = b; return { choices: [{ message: { content: 'Try the version 9 patch for Windows.' } }] }; } } }, other: 1 }, { memory: m, bank: 'b' });
  await oa.chat.completions.create({ model: 'x', messages: [{ role: 'user', content: 'What version does the customer run?' }] });
  assert.match(seen.messages[0].content, /version 9/);
  assert.equal(oa.other, 1);
  const an = wrapAnthropic({ messages: { create: async (b) => { seen = b; return { content: [{ type: 'text', text: 'ok' }] }; } } }, { memory: m, bank: 'b' });
  await an.messages.create({ system: 'Be kind.', messages: [{ role: 'user', content: 'Which Windows version does the customer run?' }] });
  assert.match(seen.system, /^Be kind\./);
  assert.match(seen.system, /memories-/);
  m.close(); done();
});

test('text helpers', () => {
  assert.deepEqual(terms('deploys deployed deploying'), ['deploy', 'deploy', 'deploy']);
  assert.ok(entities('Alice Smith fixed src/db/pool.ts').some((e) => e.key === 'src/db/pool.ts'));
  assert.ok(chunks('word '.repeat(2000)).every((c) => c.length <= 840));
});

test('page export writes files', async () => {
  const { m, home, done } = fresh();
  m.createBank('b');
  m.setPage('b', 'Guide/Setup', { pinned: 'Run it.' });
  const files = await m.exportPages('b', path.join(home, 'out'));
  assert.match(fs.readFileSync(files[0], 'utf8'), /Run it/);
  m.close(); done();
});

test('old memories expire when a bank has a time limit', async () => {
  const { m, done } = fresh();
  m.createBank('b', { retentionDays: 30 });
  await m.retain('b', user('An old line about ropes.'));
  const st = m.need('b');
  const r = [...st.records.values()][0];
  m.store.write(st, { put: [{ ...r, created: Date.now() - 40 * 864e5 }] });
  await m.retain('b', user('A new line about sails.'));
  assert.equal(m.list('b').total, 1);
  m.close(); done();
});

test('names: real names are listed, words that only start a sentence are not', async () => {
  const { m, done } = fresh();
  await m.retain('b', user('Prices are kept by Mira in Redis.'));
  await m.retain('b', user('Always ask Mira first.'));
  assert.deepEqual(m.entities('b').map((e) => e.name).sort(), ['Mira', 'Redis']);
  assert.deepEqual(m.stats('b').visible.user, 2);
  m.close(); done();
});
