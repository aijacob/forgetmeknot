import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { fresh } from './helpers.js';
import { createServer, createToken } from '../src/server.js';

const run = (cmd, args, opts, input) => new Promise((r) => { const p = spawn(cmd, args, opts); let o = '', e = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { e += d; }); p.on('close', (c) => r({ c, o, e })); p.stdin.end(input ?? ''); });

test('a local model server is used for extraction, answers and embeddings, and gets no secrets', async () => {
  const seen = [];
  const s = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { seen.push(b); const j = JSON.parse(b); r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(q.url.endsWith('/embeddings') ? { data: j.input.map((_, index) => ({ index, embedding: [1, index, 0] })) } : { choices: [{ message: { content: '```json\n{"facts":[{"text":"The harbour gate opens at six."}],"answer":"At six.","citations":[],"confidence":1}\n```' } }] })); }); });
  await new Promise((r) => { s.listen(0, '127.0.0.1', r); });
  const baseUrl = `http://127.0.0.1:${s.address().port}/v1`;
  const f = fresh({ llm: { provider: 'custom', baseUrl, model: 'm' }, embedder: { provider: 'custom', baseUrl, model: 'e' } });
  const r = await f.m.retain('b', { content: `The gate opens at six. ${'Filler sentence here. '.repeat(12)} key AKIAIOSFODNN7EXAMPLE`, source: 'user' });
  assert.equal(r.model, true);
  assert.equal((await f.m.reflect('b', 'when does the gate open, password=hunter2hunter2')).answer, 'At six.');
  assert.ok(seen.length >= 3);
  assert.ok(!seen.join().includes('AKIAIOSFODNN7EXAMPLE') && !seen.join().includes('hunter2hunter2'));
  s.close(); f.m.close(); f.done();
});

const py = spawnSync('python3', ['--version']).status === 0;
test('the Python client works', { skip: !py }, async (t0) => {
  const f = fresh();
  await f.m.retain('a b', { content: 'Boats leave at noon.', source: 'user' });
  const s = await createServer(f.m, { port: 0 });
  t0.after(() => { s.closeAllConnections(); s.close(); f.m.close(); f.done(); });
  const t = createToken(f.m.store, { access: 'write' });
  const code = `import sys\nsys.path.insert(0, sys.argv[1])\nfrom forgetmeknot import Client, ForgetmeknotError\nc = Client(sys.argv[2])\nc.retain("a b", "Ferries leave at dusk.", tags=["x"])\nprint(c.recall("a b", "when do ferries leave")["memories"][0]["text"])\ntry:\n    c.create_bank("z")\nexcept ForgetmeknotError as e:\n    print(e.status)\ntry:\n    Client("http://example.com", "t")\nexcept ValueError:\n    print("https only")`;
  const r = await run('python3', ['-c', code, fileURLToPath(new URL('../clients/python', import.meta.url)), `http://127.0.0.1:${s.address().port}`], { env: { ...process.env, FORGETMEKNOT_TOKEN: t.token, PYTHONDONTWRITEBYTECODE: '1', NO_PROXY: '*' } });
  assert.equal(r.o.replace(/\r/g, ''), 'Ferries leave at dusk.\n403\nhttps only\n', r.e);
});

test('the hooks work from the command line across two sessions', async () => {
  const f = fresh(); f.m.close();
  const cli = new URL('../src/cli.js', import.meta.url);
  const proj = path.join(f.home, 'shop'); fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  const tr = path.join(f.home, 't.jsonl');
  fs.writeFileSync(tr, JSON.stringify({ type: 'user', message: { content: 'We decided to always deploy the shop on Tuesdays.' } }));
  const env = { ...process.env, FORGETMEKNOT_HOME: f.home, FORGETMEKNOT_KEY: '', FORGETMEKNOT_PASSPHRASE: '' };
  const hook = (n, i) => run(process.execPath, [fileURLToPath(cli), 'hook', n], { env }, JSON.stringify({ cwd: proj, ...i }));
  assert.equal((await hook('session-start', {})).o, '');
  assert.equal((await hook('save', { transcript_path: tr, session_id: 's1' })).c, 0);
  assert.match(JSON.parse((await hook('session-start', {})).o).hookSpecificOutput.additionalContext, /Tuesdays/);
  assert.match(JSON.parse((await hook('prompt', { prompt: 'when do we deploy the shop?' })).o).hookSpecificOutput.additionalContext, /Tuesdays/);
  assert.equal((await hook('prompt', { prompt: 'write a poem about winter clouds' })).o, '');
  f.done();
});
