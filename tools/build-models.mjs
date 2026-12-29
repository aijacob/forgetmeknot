// Rebuilds models/*.bin and models/net.wasm from public sources. Not needed to use the package.
//   pip install ziglang && node tools/build-models.mjs
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const OUT = new URL('../models/', import.meta.url);
const HF = 'https://huggingface.co';
const SOURCES = {
  meaning: { repo: 'minishlab/potion-base-8M', license: 'MIT' },
  rerank: { repo: process.env.RERANK ?? 'cross-encoder/ms-marco-MiniLM-L6-v2', license: 'Apache-2.0' },
};
const get = async (repo, f) => { const local = process.env.MODELS && `${process.env.MODELS}/${repo.split('/')[1]}/${f}`; if (local && fs.existsSync(local)) return fs.readFileSync(local); const r = await fetch(`${HF}/${repo}/resolve/main/${f}`); if (!r.ok) throw new Error(`${repo}/${f}: ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
function tensors(b) {
  const n = Number(b.readBigUInt64LE(0)), h = JSON.parse(b.subarray(8, 8 + n)), base = 8 + n, out = {};
  for (const [k, v] of Object.entries(h)) if (v.dtype === 'F32') out[k.replace(/^bert\./, '')] = { shape: v.shape, data: new Float32Array(b.buffer.slice(b.byteOffset + base + v.data_offsets[0], b.byteOffset + base + v.data_offsets[1])) };
  return out;
}
const vocabOf = (t) => { const v = []; for (const [k, i] of Object.entries(JSON.parse(t).model.vocab)) v[i] = k; return v; };
// 8 bits per number with one scale per row
function pack({ shape, data }) {
  const cols = shape.at(-1), rows = data.length / cols, scale = new Float32Array(rows), q = new Int8Array(data.length);
  for (let r = 0; r < rows; r++) { let m = 1e-12; for (let i = 0; i < cols; i++) m = Math.max(m, Math.abs(data[r * cols + i])); scale[r] = m / 127; for (let i = 0; i < cols; i++) q[r * cols + i] = Math.round(data[r * cols + i] / scale[r]); }
  return [Buffer.from(scale.buffer), Buffer.from(q.buffer)];
}
function save(name, head, parts) {
  const h = Buffer.from(JSON.stringify(head)), n = Buffer.alloc(4);
  n.writeUInt32LE(h.length);
  const all = Buffer.concat([n, h, ...parts]);
  fs.writeFileSync(new URL(`${name}.bin`, OUT), all);
  console.log(name, all.length, crypto.createHash('sha256').update(all).digest('hex'));
}
fs.mkdirSync(OUT, { recursive: true });
{
  const { repo, license } = SOURCES.meaning, t = tensors(await get(repo, 'model.safetensors')).embeddings;
  save('meaning', { source: repo, license, rows: t.shape[0], dim: t.shape[1], vocab: vocabOf(await get(repo, 'tokenizer.json')) }, pack(t));
}
{
  const { repo, license } = SOURCES.rerank, t = tensors(await get(repo, 'model.safetensors')), c = JSON.parse(await get(repo, 'config.json'));
  const list = [], parts = [];
  for (const [k, v] of Object.entries(t)) { const eight = v.shape.length > 1; list.push({ k, shape: v.shape, eight }); if (eight) parts.push(...pack(v)); else parts.push(Buffer.from(v.data.buffer)); }
  save('rerank', { source: repo, license, dim: c.hidden_size, layers: c.num_hidden_layers, heads: c.num_attention_heads, ff: c.intermediate_size, tensors: list, vocab: vocabOf(await get(repo, 'tokenizer.json')) }, parts);
}
execFileSync('python3', ['-m', 'ziglang', 'cc', '-target', 'wasm32-freestanding', '-O3', '-mcpu=generic+simd128+relaxed_simd+atomics+bulk_memory+mutable_globals', '-nostdlib',
  ...['--no-entry', '--import-memory', '--shared-memory', '--max-memory=268435456', '--export=__stack_pointer', '--export=__heap_base', '-z,stack-size=8192', '--strip-all'].map((x) => `-Wl,${x}`),
  '-o', fileURLToPath(new URL('net.wasm', OUT)), fileURLToPath(new URL('./net.c', import.meta.url))], { stdio: 'inherit' });
