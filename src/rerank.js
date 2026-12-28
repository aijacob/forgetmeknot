// A small transformer that reads the question and one memory together and says how well they fit.
// Two attention layers, 4.4 million weights, run here on the CPU through a 337-byte WebAssembly core. Nothing leaves the machine.
// Model: ms-marco-TinyBERT-L2-v2 by the Sentence Transformers team (Apache-2.0), shrunk to 8-bit numbers.
import fs from 'node:fs';
import { readModel } from './meaning.js';
import { WordPiece } from './wordpiece.js';

const MAX = 160;
let net;
function load() {
  if (net) return net;
  const { head, data, start } = readModel('rerank');
  const { dim, layers, heads, ff } = head;
  const { mem, mm } = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(new URL('../models/kernel.wasm', import.meta.url)))).exports;
  let top = 64;
  const claim = (n) => { const at = top; top = (top + n * 4 + 63) & ~63; const need = Math.ceil((top - mem.buffer.byteLength) / 65536); if (need > 0) mem.grow(need); return at; };
  const T = {};
  let at = start;
  const floats = (n) => { const f = new Float32Array(data.buffer.slice(data.byteOffset + at, data.byteOffset + at + n * 4)); at += n * 4; return f; };
  for (const { k, shape, eight } of head.tensors) {
    const cols = shape.at(-1), size = shape.reduce((a, b) => a * b, 1);
    if (!eight) { T[k] = floats(size); continue; }
    const scale = floats(size / cols), q = new Int8Array(data.buffer, data.byteOffset + at, size);
    at += size;
    if (k.includes('word_embeddings')) { T[k] = { scale, q }; continue; } // looked up as needed, kept small
    const f = new Float32Array(size);
    for (let i = 0; i < size; i++) f[i] = q[i] * scale[(i / cols) | 0];
    T[k] = f;
  }
  const put = (f) => { const p = claim(f.length); new Float32Array(mem.buffer, p, f.length).set(f); return p; };
  const dense = (name, m, d) => ({ w: put(T[`${name}.weight`]), b: put(T[`${name}.bias`]), m, d });
  const L = Array.from({ length: layers }, (_, i) => { const p = `encoder.layer.${i}.`; return {
    q: dense(`${p}attention.self.query`, dim, dim), k: dense(`${p}attention.self.key`, dim, dim), v: dense(`${p}attention.self.value`, dim, dim), o: dense(`${p}attention.output.dense`, dim, dim),
    n1: [T[`${p}attention.output.LayerNorm.weight`], T[`${p}attention.output.LayerNorm.bias`]], up: dense(`${p}intermediate.dense`, ff, dim), down: dense(`${p}output.dense`, dim, ff), n2: [T[`${p}output.LayerNorm.weight`], T[`${p}output.LayerNorm.bias`]] }; });
  const buf = Object.fromEntries(['x', 'q', 'k', 'v', 'c', 'h'].map((n) => [n, claim(MAX * dim)]));
  buf.f = claim(MAX * ff); buf.kt = claim(MAX * dim); buf.s = claim(MAX * MAX); buf.vt = claim(MAX * dim * 2); buf.zero = claim(Math.max(ff, MAX));
  net = { head, dim, heads, ff, L, T, mem, mm, buf, tok: new WordPiece(head.vocab), pool: dense('pooler.dense', dim, dim), f32: new Float32Array(mem.buffer) };
  return net;
}

function norm(f, at, n, dim, [w, b]) {
  for (let r = 0; r < n; r++) {
    const o = at + r * dim;
    let m = 0, s = 0;
    for (let i = 0; i < dim; i++) m += f[o + i];
    m /= dim;
    for (let i = 0; i < dim; i++) { const d = f[o + i] - m; s += d * d; }
    const k = 1 / Math.sqrt(s / dim + 1e-12);
    for (let i = 0; i < dim; i++) f[o + i] = (f[o + i] - m) * k * w[i] + b[i];
  }
}
// gelu(x), from a table: fine enough that scores match the original to about three decimals
const G = new Float32Array(16385);
for (let i = 0; i <= 16384; i++) { const x = i / 1024 - 8, t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2), e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2); G[i] = x * 0.5 * (1 + Math.sign(x) * e); }
const gelu = (x) => (x >= 8 ? x : x <= -8 ? 0 : G[((x + 8) * 1024 + 0.5) | 0]);

function forward(ids, split) {
  const { dim, heads, ff, L, T, mm, buf, pool, f32: f } = net;
  const n = ids.length, X = buf.x >> 2, we = T['embeddings.word_embeddings.weight'], pe = T['embeddings.position_embeddings.weight'], te = T['embeddings.token_type_embeddings.weight'];
  for (let r = 0; r < n; r++) { const s = we.scale[ids[r]], e = ids[r] * dim, t = (r >= split ? 1 : 0) * dim; for (let i = 0; i < dim; i++) f[X + r * dim + i] = we.q[e + i] * s + pe[r * dim + i] + te[t + i]; }
  norm(f, X, n, dim, [T['embeddings.LayerNorm.weight'], T['embeddings.LayerNorm.bias']]);
  const run = (a, d, out) => mm(a, n, d.w, d.m, d.d, d.b, out);
  const hd = dim / heads, root = 1 / Math.sqrt(hd), Q = buf.q >> 2, K = buf.k >> 2, V = buf.v >> 2, C = buf.c >> 2, H = buf.h >> 2, F = buf.f >> 2;
  for (const l of L) {
    run(buf.x, l.q, buf.q); run(buf.x, l.k, buf.k); run(buf.x, l.v, buf.v);
    for (let h = 0; h < heads; h++) {
      const o = h * hd;
      for (let r = 0; r < n; r++) {
        const row = new Float32Array(n);
        let top = -Infinity;
        for (let c = 0; c < n; c++) { let s = 0; const a = Q + r * dim + o, b = K + c * dim + o; for (let i = 0; i < hd; i++) s += f[a + i] * f[b + i]; row[c] = s * root; if (row[c] > top) top = row[c]; }
        let sum = 0;
        for (let c = 0; c < n; c++) sum += (row[c] = Math.exp(row[c] - top));
        const out = C + r * dim + o;
        for (let i = 0; i < hd; i++) f[out + i] = 0;
        for (let c = 0; c < n; c++) { const p = row[c] / sum; if (p < 1e-7) continue; const v = V + c * dim + o; for (let i = 0; i < hd; i++) f[out + i] += p * f[v + i]; }
      }
    }
    run(buf.c, l.o, buf.h);
    for (let i = 0; i < n * dim; i++) f[X + i] += f[H + i];
    norm(f, X, n, dim, l.n1);
    run(buf.x, l.up, buf.f);
    for (let i = 0; i < n * ff; i++) f[F + i] = gelu(f[F + i]);
    run(buf.f, l.down, buf.h);
    for (let i = 0; i < n * dim; i++) f[X + i] += f[H + i];
    norm(f, X, n, dim, l.n2);
  }
  mm(buf.x, 1, pool.w, pool.m, pool.d, pool.b, buf.h);
  let y = T['classifier.bias'][0];
  for (let i = 0; i < dim; i++) y += Math.tanh(f[H + i]) * T['classifier.weight'][i];
  return y;
}

/** One score per text. Higher fits the question better. */
export function rerank(question, texts) {
  const { tok } = load();
  const q = tok.encode(question, 48);
  return texts.map((t) => forward([tok.cls, ...q, tok.sep, ...tok.encode(t, MAX - 3 - q.length), tok.sep], q.length + 2));
}
