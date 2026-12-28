import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Forgetmeknot } from '../src/index.js';
export function fresh(opts = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-test-')));
  const dirs = { data: path.join(home, 'data'), config: path.join(home, 'config') };
  const open = (o = {}) => new Forgetmeknot({ dirs, env: {}, ...opts, ...o });
  return { home, dirs, open, m: open(), done: () => fs.rmSync(home, { recursive: true, force: true }) };
}
export const allBytes = (dir) => Buffer.concat(fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f)));
