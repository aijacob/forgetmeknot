// A transformer that reads the question and one memory together, with the line before it, and says how well they fit.
// Six attention layers, 22.7 million weights, run on this machine's processor through a small WebAssembly core. Nothing leaves the machine.
// Model: ms-marco-MiniLM-L6-v2 by the Sentence Transformers team (Apache-2.0), shrunk to 8-bit numbers. Core: tools/net.c.
import fs from 'node:fs';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { readModel } from './meaning.js';
import { WordPiece } from './wordpiece.js';

const MAX = 256, BATCH = 64;
/** One thread's view of the network. Each thread gets its own stack and work space; the weights are shared. */
export function reader({ module, memory, at }, slot) {
  const { read, __stack_pointer: stack } = new WebAssembly.Instance(module, { env: { memory } }).exports;
  if (slot) stack.value = at.stacks + slot * 8192;
  const ctl = new Int32Array(memory.buffer, at.ctl, 4), lens = new Int32Array(memory.buffer, at.lens, BATCH * 2), out = new Float32Array(memory.buffer, at.out, BATCH);
  // ctl[0] holds batch number, item count and next item in one word, so an item is handed out exactly once.
  return () => {
    for (;;) {
      const v = Atomics.load(ctl, 0), i = v & 255;
      if (i >= ((v >> 8) & 255)) return;
      if (Atomics.compareExchange(ctl, 0, v, v + 1) !== v) continue;
      out[i] = read(at.net, at.ids + i * MAX * 4, lens[i * 2], lens[i * 2 + 1], at.work + slot * at.room);
      Atomics.add(ctl, 1, 1);
      Atomics.notify(ctl, 1);
    }
  };
}

let net;
function load() {
  if (net) return net;
  const { head, data, start } = readModel('rerank');
  const { dim, layers, heads, ff } = head;
  const threads = Math.max(1, Math.min(+process.env.FORGETMEKNOT_THREADS || Math.min(4, os.availableParallelism()), 8));
  const memory = new WebAssembly.Memory({ initial: Math.ceil((data.length * 1.05 + threads * 6e6 + 4e6) / 65536), maximum: 4096, shared: true });
  const module = new WebAssembly.Module(fs.readFileSync(new URL('../models/net.wasm', import.meta.url)));
  const { sums, room, __heap_base: base } = new WebAssembly.Instance(module, { env: { memory } }).exports;
  let top = (base.value + 63) & ~63, from = start;
  const claim = (n) => { const p = top; top = (top + n + 63) & ~63; return p; };
  const copy = (n) => { const p = claim(n); new Uint8Array(memory.buffer, p, n).set(data.subarray(from, from + n)); from += n; return p; };
  const T = {};
  for (const { k, shape, eight } of head.tensors) {
    const cols = shape.at(-1), size = shape.reduce((a, b) => a * b, 1);
    T[k] = eight ? { scale: copy((size / cols) * 4), w: copy(size), m: size / cols, d: cols } : { w: copy(size * 4) };
  }
  // The few small tables are plain numbers in the core, so they are widened here.
  const plain = (k) => { const { scale, w, m, d } = T[k], p = claim(m * d * 4), f = new Float32Array(memory.buffer, p, m * d), q = new Int8Array(memory.buffer, w, m * d), s = new Float32Array(memory.buffer, scale, m); for (let i = 0; i < f.length; i++) f[i] = q[i] * s[(i / d) | 0]; return p; };
  const table = [dim, heads, ff, layers], dense = [];
  const add = (k) => { const t = T[`${k}.weight`]; dense.push(table.length); table.push(t.w, t.scale, T[`${k}.bias`].w, claim(t.m * 4), t.m, t.d); };
  const norm = (k) => table.push(T[`${k}.weight`].w, T[`${k}.bias`].w);
  const words = T['embeddings.word_embeddings.weight'];
  table.push(words.w, words.scale, plain('embeddings.position_embeddings.weight'), plain('embeddings.token_type_embeddings.weight'));
  norm('embeddings.LayerNorm');
  add('pooler.dense');
  table.push(plain('classifier.weight'), T['classifier.bias'].w);
  for (let i = 0; i < layers; i++) {
    const l = `encoder.layer.${i}.`;
    for (const k of ['attention.self.query', 'attention.self.key', 'attention.self.value', 'attention.output.dense', 'intermediate.dense', 'output.dense']) add(l + k);
    norm(`${l}attention.output.LayerNorm`); norm(`${l}output.LayerNorm`);
  }
  const at = { net: claim(table.length * 4), ctl: claim(16), lens: claim(BATCH * 8), out: claim(BATCH * 4), ids: claim(BATCH * MAX * 4) };
  new Int32Array(memory.buffer, at.net, table.length).set(table);
  for (const o of dense) sums(at.net + o * 4);
  at.room = (room(at.net, MAX) + 63) & ~63;
  at.stacks = claim(8192 * (threads + 1));
  at.work = claim(at.room * threads);
  const shared = { module, memory, at };
  net = { tok: new WordPiece(head.vocab), at, memory, run: reader(shared, 0), ctl: new Int32Array(memory.buffer, at.ctl, 4), batch: 0, helpers: [] };
  for (let slot = 1; slot < threads; slot++) {
    try {
      const w = new Worker(new URL('./reader.js', import.meta.url), { workerData: { ...shared, slot }, stdin: false, env: {}, resourceLimits: { maxOldGenerationSizeMb: 32 } });
      w.on('error', () => {}); w.unref();
      net.helpers.push(w);
    } catch { break; } // fewer threads, same answers
  }
  return net;
}

/** One score per item { text, before }. Higher fits the question better: above 0 it usually answers it. */
export function rerank(question, items) {
  const n = load(), { tok, at, memory, ctl } = n;
  const q = tok.encode(question, 64), scores = [];
  for (let from = 0; from < items.length; from += BATCH) {
    const part = items.slice(from, from + BATCH);
    const ids = new Int32Array(memory.buffer, at.ids, BATCH * MAX), lens = new Int32Array(memory.buffer, at.lens, BATCH * 2), out = new Float32Array(memory.buffer, at.out, BATCH);
    part.forEach((it, i) => {
      const room = MAX - 3 - q.length, own = tok.encode(it.text, room), left = Math.min(room - own.length, 110);
      const before = it.before && left > 8 ? tok.encode(it.before.slice(-600)).slice(-left) : [];
      const all = [tok.cls, ...q, tok.sep, ...before, ...own, tok.sep];
      ids.set(all, i * MAX); lens[i * 2] = all.length; lens[i * 2 + 1] = q.length + 2;
    });
    Atomics.store(ctl, 1, 0);
    n.batch = (n.batch + 1) & 0x7fff;
    Atomics.store(ctl, 0, (n.batch << 16) | (part.length << 8));
    Atomics.add(ctl, 2, 1); Atomics.notify(ctl, 2);
    n.run();
    for (let d; (d = Atomics.load(ctl, 1)) < part.length;) if (Atomics.wait(ctl, 1, d, 10_000) === 'timed-out') throw new Error('the reranker stopped answering');
    for (let i = 0; i < part.length; i++) scores.push(out[i]);
    ids.fill(0); // the text does not stay behind
  }
  return scores;
}
