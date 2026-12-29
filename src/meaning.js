// Search by meaning, built in. A table of word-piece vectors is averaged per text: no network, no server, about 1 ms per 100 memories.
// Model: potion-base-8M by Minish Lab (MIT), shrunk to 8-bit numbers. Rebuild it with tools/build-models.mjs.
import fs from 'node:fs';
import { WordPiece } from './wordpiece.js';

export function readModel(name) {
  const b = fs.readFileSync(new URL(`../models/${name}.bin`, import.meta.url));
  const n = b.readUInt32LE(0);
  return { head: JSON.parse(b.subarray(4, 4 + n)), data: b, start: 4 + n };
}
let model;
function load() {
  if (model) return model;
  const { head, data, start } = readModel('meaning');
  const { rows, dim, vocab } = head;
  const at = start + rows * 4;
  const scale = new Float32Array(data.buffer.slice(data.byteOffset + start, data.byteOffset + at));
  model = { dim, tok: new WordPiece(vocab), scale, table: new Int8Array(data.buffer, data.byteOffset + at, rows * dim) };
  return model;
}
export function meaning(text) {
  const { dim, tok, scale, table } = load();
  const v = new Float32Array(dim);
  let n = 0;
  for (const id of tok.encode(text)) {
    if (id === tok.unk) continue;
    const s = scale[id], o = id * dim;
    for (let i = 0; i < dim; i++) v[i] += table[o + i] * s;
    n++;
  }
  if (!n) return null;
  let l = 0;
  for (let i = 0; i < dim; i++) l += v[i] * v[i];
  l = Math.sqrt(l) || 1;
  for (let i = 0; i < dim; i++) v[i] /= l;
  return v;
}
