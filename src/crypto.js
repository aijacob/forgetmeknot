// Key handling and authenticated encryption. Only node:crypto primitives are used here.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ALG = 'aes-256-gcm';
export const randomId = (n = 12) => crypto.randomBytes(n).toString('hex');

export function seal(key, plaintext, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv(ALG, key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

export function open(key, blob, aad) {
  const b = Buffer.from(blob);
  if (b.length < 28) throw new Error('integrity check failed: record too short');
  const d = crypto.createDecipheriv(ALG, key, b.subarray(0, 12), { authTagLength: 16 });
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(b.subarray(12, 28));
  try {
    return Buffer.concat([d.update(b.subarray(28)), d.final()]);
  } catch {
    throw new Error('integrity check failed: the record was changed, moved, or the key is wrong');
  }
}

export const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest('hex');
export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
export const subkey = (key, label) => Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), `forgetmeknot/${label}`, 32));

// Compares hashes, so inputs of any length take the same path.
export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export const SCRYPT = { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
export function passKey(passphrase, salt, params = SCRYPT) {
  if (String(passphrase).length < 12) throw new Error('the passphrase must be at least 12 characters');
  return crypto.scryptSync(String(passphrase).normalize('NFKC'), salt, 32, { ...params, maxmem: SCRYPT.maxmem });
}

function parseKey(text, where) {
  const t = String(text).trim();
  const b = /^[0-9a-f]{64}$/i.test(t) ? Buffer.from(t, 'hex') : Buffer.from(t, 'base64');
  if (b.length !== 32) throw new Error(`${where} must hold a 32-byte key in hex or base64`);
  return b;
}

export function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink()) throw new Error(`refusing to use a symlinked directory: ${dir}`);
  if (process.platform !== 'win32') {
    if (st.uid !== process.getuid()) throw new Error(`${dir} belongs to another user`);
    if (st.mode & 0o077) fs.chmodSync(dir, 0o700);
  }
}

// Written to a temp file and renamed, so a crash never leaves half a file.
export function writePrivate(file, data) {
  const tmp = `${file}.${randomId(4)}.tmp`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// First writer wins. Two processes starting together must end up with the same key, not one each.
function createOnce(file, data) {
  const tmp = `${file}.${randomId(4)}.tmp`;
  writePrivate(tmp, data);
  try { fs.linkSync(tmp, file); } catch (e) {
    if (e.code !== 'EEXIST') { // no hard links on this disk
      try { fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 }); } catch (x) { if (x.code !== 'EEXIST') throw x; }
    }
  } finally { fs.rmSync(tmp, { force: true }); }
}

/**
 * Where the master key comes from, first match wins:
 *   1. FORGETMEKNOT_KEY              32 bytes, hex or base64
 *   2. FORGETMEKNOT_PASSPHRASE       stretched with scrypt
 *   3. keyCommand in config.json    argv array, run without a shell (Keychain, 1Password, pass...)
 *   4. a random key file, mode 0600, kept in a different folder from the data
 */
export function loadMasterKey(configDir, { env = process.env, config = {}, create = true } = {}) {
  if (env.FORGETMEKNOT_KEY) return { key: parseKey(env.FORGETMEKNOT_KEY, 'FORGETMEKNOT_KEY'), source: 'env' };
  if (env.FORGETMEKNOT_PASSPHRASE) {
    const f = path.join(configDir, 'salt');
    if (!fs.existsSync(f)) createOnce(f, crypto.randomBytes(16).toString('hex'));
    return { key: passKey(env.FORGETMEKNOT_PASSPHRASE, Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex')), source: 'passphrase' };
  }
  if (config.keyCommand) {
    const [cmd, ...args] = config.keyCommand;
    const out = execFileSync(cmd, args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'inherit'] });
    return { key: parseKey(out, 'the keyCommand output'), source: 'command' };
  }
  const f = path.join(configDir, 'master.key');
  if (!fs.existsSync(f)) {
    if (!create) throw new Error(`no key found at ${f}`);
    createOnce(f, crypto.randomBytes(32).toString('hex') + '\n');
  }
  const st = fs.lstatSync(f);
  if (!st.isFile()) throw new Error(`${f} is not a regular file`);
  if (process.platform !== 'win32' && st.mode & 0o077) throw new Error(`${f} can be read by other users. Run: chmod 600 ${f}`);
  return { key: parseKey(fs.readFileSync(f, 'utf8'), f), source: 'file' };
}
