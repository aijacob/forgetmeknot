// Encrypted storage. SQLite holds ciphertext, random ids and timestamps of rows. Nothing else.
// The search index lives in memory only, so no plaintext index ever reaches the disk.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensurePrivateDir, hmac, loadMasterKey, open, randomId, safeEqual, seal, subkey, writePrivate } from './crypto.js';

const emit = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w).includes('SQLite is an experimental') ? undefined : emit.call(process, w, ...a));
const { DatabaseSync } = await import('node:sqlite');

const SCHEMA = 1;
const GENESIS = '0'.repeat(64);
// Order-free digest of all rows in a bank. It catches rows that were removed or rolled back one at a time,
// which per-row encryption alone cannot see.
const rowHash = (id, blob) => crypto.createHash('sha256').update(id).update(Buffer.from(blob)).digest();
const xor = (a, b) => { for (let i = 0; i < 32; i++) a[i] ^= b[i]; return a; };

export function defaultDirs(env = process.env) {
  if (env.FORGETMEKNOT_HOME) {
    const h = path.resolve(env.FORGETMEKNOT_HOME);
    return { data: path.join(h, 'data'), config: path.join(h, 'config') };
  }
  const home = os.homedir();
  if (process.platform === 'win32') {
    return {
      data: path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'forgetmeknot'),
      config: path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'forgetmeknot'),
    };
  }
  return {
    data: path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'forgetmeknot'),
    config: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'forgetmeknot'),
  };
}

export class Store {
  constructor({ dirs = defaultDirs(), env = process.env } = {}) {
    this.dirs = dirs;
    ensurePrivateDir(dirs.config);
    ensurePrivateDir(dirs.data);
    this.config = this.readConfig();
    this.file = path.join(dirs.data, 'memory.db');
    // Another process may create it in the same instant. Then its file is used.
    if (!fs.existsSync(this.file)) try { fs.closeSync(fs.openSync(this.file, 'wx', 0o600)); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (fs.lstatSync(this.file).isSymbolicLink()) throw new Error('refusing to open a symlinked database');
    const k = loadMasterKey(dirs.config, { env, config: this.config });
    this.keySource = k.source;
    this.master = subkey(k.key, 'wrap');
    this.auditKey = subkey(k.key, 'audit');
    this.nameKey = subkey(k.key, 'names');
    this.db = new DatabaseSync(this.file);
    // secure_delete overwrites freed pages. A rollback journal is removed after each commit; a WAL would linger.
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v BLOB NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS banks(id TEXT PRIMARY KEY, name_tag TEXT UNIQUE NOT NULL, wrapped BLOB NOT NULL, body BLOB NOT NULL, version INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, bank TEXT NOT NULL REFERENCES banks(id) ON DELETE CASCADE, body BLOB NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS records_bank ON records(bank);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, bank TEXT NOT NULL REFERENCES banks(id) ON DELETE CASCADE, body BLOB NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS turns(session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, seq INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY(session, seq)) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS side(bank TEXT NOT NULL REFERENCES banks(id) ON DELETE CASCADE, k TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY(bank, k)) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY, body BLOB NOT NULL, hash TEXT NOT NULL) STRICT;`);
    // With the wrong key nothing may stay open: Windows would keep the file locked.
    try { this.checkKey(); } catch (e) { this.db.close(); throw e; }
    this.keys = new Map();
    this.cache = new Map();
  }

  readConfig() {
    const f = path.join(this.dirs.config, 'config.json');
    if (!fs.existsSync(f)) return {};
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (c.keyCommand && !(Array.isArray(c.keyCommand) && c.keyCommand.length && c.keyCommand.every((x) => typeof x === 'string'))) {
      throw new Error('keyCommand must be an array such as ["security", "find-generic-password", "-w", "-s", "forgetmeknot"]');
    }
    return c;
  }

  writeConfig(patch) {
    this.config = { ...this.config, ...patch };
    writePrivate(path.join(this.dirs.config, 'config.json'), JSON.stringify(this.config, null, 2) + '\n');
  }

  checkKey() {
    const row = this.db.prepare('SELECT v FROM meta WHERE k=?').get('keycheck');
    if (!row) {
      const has = this.db.prepare('SELECT count(*) n FROM banks').get().n + this.db.prepare('SELECT count(*) n FROM audit').get().n;
      if (has) throw new Error('integrity check failed: the key check is missing from a database that holds data');
      this.db.prepare('INSERT OR IGNORE INTO meta VALUES(?,?)').run('keycheck', seal(this.master, `ok:${SCHEMA}`, 'keycheck'));
      return;
    }
    let v;
    try { v = open(this.master, row.v, 'keycheck').toString(); } catch { throw new Error('wrong key for this database'); }
    if (v !== `ok:${SCHEMA}`) throw new Error(`this database uses a newer format (${v}). Update forgetmeknot.`);
  }

  tx(fn) {
    if (this.inTx) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTx = true;
    let out;
    try {
      out = fn();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      this.cache.clear();
      throw e;
    } finally { this.inTx = false; }
    if (this.anchorDirty) this.writeAnchor();
    return out;
  }

  // Several reads that must see one moment in time, while other processes may be writing.
  snapshot(fn) {
    if (this.inTx) return fn();
    this.db.exec('BEGIN');
    try { return fn(); } finally { this.db.exec('COMMIT'); }
  }

  // ---- banks ----
  nameTag(name) { return hmac(this.nameKey, name); }

  bankRow(name) { return this.db.prepare('SELECT * FROM banks WHERE name_tag=?').get(this.nameTag(name)); }

  bankKey(row) {
    if (!this.keys.has(row.id)) this.keys.set(row.id, open(this.master, row.wrapped, `bankkey:${row.id}`));
    return this.keys.get(row.id);
  }

  decodeBank(row) {
    return { id: row.id, version: row.version, ...JSON.parse(open(this.bankKey(row), row.body, `bank:${row.id}`)) };
  }

  getBank(name) {
    const row = this.bankRow(name);
    return row ? this.decodeBank(row) : null;
  }

  createBank(name, body) {
    return this.tx(() => {
      if (this.bankRow(name)) throw new Error(`bank "${name}" already exists`);
      const id = randomId();
      const key = crypto.randomBytes(32);
      this.db.prepare('INSERT INTO banks(id,name_tag,wrapped,body) VALUES(?,?,?,?)')
        .run(id, this.nameTag(name), seal(this.master, key, `bankkey:${id}`), seal(key, JSON.stringify({ ...body, name }), `bank:${id}`));
      this.audit('bank.create', { bank: id });
      return this.getBank(name);
    });
  }

  updateBank(name, patch) {
    return this.tx(() => {
      const row = this.bankRow(name);
      if (!row) throw new Error(`no bank named "${name}"`);
      const { id, version, ...body } = this.decodeBank(row);
      this.db.prepare('UPDATE banks SET body=?, version=version+1 WHERE id=?').run(seal(this.bankKey(row), JSON.stringify({ ...body, ...patch, name }), `bank:${id}`), id);
      this.audit('bank.update', { bank: id, fields: Object.keys(patch) });
      return this.getBank(name);
    });
  }

  renameBank(name, next) {
    return this.tx(() => {
      const row = this.bankRow(name);
      if (!row) throw Object.assign(new Error(`no bank named "${name}"`), { status: 404 });
      if (this.bankRow(next)) throw Object.assign(new Error(`bank "${next}" already exists`), { status: 409 });
      const { id, version, ...body } = this.decodeBank(row);
      this.db.prepare('UPDATE banks SET name_tag=?, body=?, version=version+1 WHERE id=?').run(this.nameTag(next), seal(this.bankKey(row), JSON.stringify({ ...body, name: next }), `bank:${id}`), id);
      this.audit('bank.rename', { bank: id });
      return this.getBank(next);
    });
  }
  listBanks() { return this.db.prepare('SELECT * FROM banks').all().map((r) => this.decodeBank(r)); }

  // Dropping the wrapped key makes any leftover copy of the rows unreadable, on top of secure_delete.
  deleteBank(name) {
    const ok = this.tx(() => {
      const row = this.bankRow(name);
      if (!row) return false;
      this.db.prepare('DELETE FROM records WHERE bank=?').run(row.id);
      this.db.prepare('DELETE FROM banks WHERE id=?').run(row.id);
      this.keys.delete(row.id);
      this.cache.delete(row.id);
      this.audit('bank.delete', { bank: row.id });
      return true;
    });
    if (ok) this.db.exec('VACUUM');
    return ok;
  }

  // ---- records ----
  load(bankName) { return this.snapshot(() => this.loadNow(bankName)); }

  loadNow(bankName) {
    const row = this.bankRow(bankName);
    if (!row) return null;
    const hit = this.cache.get(row.id);
    if (hit && hit.version === row.version) return hit;
    const key = this.bankKey(row);
    const records = new Map();
    const bank = this.decodeBank(row);
    const digest = Buffer.alloc(32);
    for (const r of this.db.prepare('SELECT id, body FROM records WHERE bank=?').all(row.id)) {
      xor(digest, rowHash(r.id, r.body));
      records.set(r.id, JSON.parse(open(key, r.body, `rec:${row.id}:${r.id}`)));
    }
    if (digest.toString('hex') !== (bank.digest ?? GENESIS)) throw new Error(`integrity check failed: rows in bank "${bankName}" were removed or replaced outside forgetmeknot`);
    const state = { bank, version: row.version, records, index: null };
    this.cache.set(row.id, state);
    return state;
  }

  write(state, { put = [], del = [], op, detail = {}, bankPatch = {} }) {
    return this.tx(() => {
      const row = this.db.prepare('SELECT * FROM banks WHERE id=?').get(state.bank.id);
      if (!row) throw new Error('the bank was deleted');
      // Another process wrote after this state was read. Working from old data could undo its change, so start over.
      if (row.version !== state.version) throw Object.assign(new Error('the bank changed while writing'), { conflict: true, status: 409 });
      const key = this.bankKey(row);
      const up = this.db.prepare('INSERT INTO records(id,bank,body) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE bank=excluded.bank');
      const rm = this.db.prepare('DELETE FROM records WHERE id=? AND bank=?');
      const get = this.db.prepare('SELECT body FROM records WHERE id=? AND bank=?');
      const { id: _i, version: _v, ...bankBody } = this.decodeBank(row);
      const digest = Buffer.from(bankBody.digest ?? GENESIS, 'hex');
      const drop = (id) => { const old = get.get(id, row.id); if (old) xor(digest, rowHash(id, old.body)); };
      for (const id of del) { drop(id); rm.run(id, row.id); state.records.delete(id); }
      for (const r of put) {
        const blob = seal(key, JSON.stringify(r), `rec:${row.id}:${r.id}`);
        drop(r.id);
        up.run(r.id, row.id, blob);
        xor(digest, rowHash(r.id, blob));
        state.records.set(r.id, r);
      }
      if (put.length || del.length) {
        Object.assign(bankBody, bankPatch, { digest: digest.toString('hex') });
        Object.assign(state.bank, bankPatch);
        this.db.prepare('UPDATE banks SET body=?, version=version+1 WHERE id=?').run(seal(key, JSON.stringify(bankBody), `bank:${row.id}`), row.id);
        state.version = row.version + 1;
        state.index = null;
      }
      if (op) this.audit(op, { bank: row.id, put: put.length, del: del.length, ...detail });
    });
  }

  // ---- side notes: small encrypted values that change often, such as how often a memory was used.
  // They do not touch the bank's version, so writing one never forces the index to be rebuilt.
  getSide(bank, k) {
    const row = this.bankRow(bank);
    const r = row && this.db.prepare('SELECT body FROM side WHERE bank=? AND k=?').get(row.id, k);
    return r ? JSON.parse(open(this.bankKey(row), r.body, `side:${row.id}:${k}`)) : null;
  }
  setSide(bank, k, v) {
    const row = this.bankRow(bank);
    if (row) this.db.prepare('INSERT INTO side VALUES(?,?,?) ON CONFLICT(bank,k) DO UPDATE SET body=excluded.body').run(row.id, k, seal(this.bankKey(row), JSON.stringify(v), `side:${row.id}:${k}`));
  }

  trimSide(bank, start, keep) { const row = this.bankRow(bank); if (row) this.db.prepare('DELETE FROM side WHERE bank=? AND k IN (SELECT k FROM side WHERE bank=? AND k >= ? AND k < ?  ORDER BY k LIMIT -1 OFFSET ?)').run(row.id, row.id, start, `${start}\uffff`, keep); }

  // ---- sessions: whole conversations, kept apart from memories ----
  sessionId(bankRow, name) { return hmac(this.bankKey(bankRow), `session:${name}`).slice(0, 32); }
  getSession(bank, name) {
    const row = this.bankRow(bank);
    if (!row) return null;
    const id = this.sessionId(row, name);
    const r = this.db.prepare('SELECT body FROM sessions WHERE id=? AND bank=?').get(id, row.id);
    return r ? { id, ...JSON.parse(open(this.bankKey(row), r.body, `session:${id}`)) } : null;
  }
  listSessions(bank) {
    const row = this.bankRow(bank);
    return row ? this.db.prepare('SELECT id, body FROM sessions WHERE bank=?').all(row.id).map((r) => ({ id: r.id, ...JSON.parse(open(this.bankKey(row), r.body, `session:${r.id}`)) })) : [];
  }
  putSession(bank, name, patch, turns = []) {
    return this.tx(() => {
      const row = this.bankRow(bank);
      if (!row) throw new Error(`no bank named "${bank}"`);
      const key = this.bankKey(row);
      const { id, ...cur } = this.getSession(bank, name) ?? { id: this.sessionId(row, name), name, started: Date.now(), next: 0, seen: [] };
      const next = { ...cur, ...patch, updated: patch.updated ?? Date.now() };
      const add = [];
      for (const t of turns) { if (t.key && next.seen.includes(t.key)) continue; if (t.key) next.seen.push(t.key); add.push({ ...t, seq: next.next++ }); }
      next.seen = next.seen.slice(-5000);
      this.db.prepare('INSERT INTO sessions VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(id, row.id, seal(key, JSON.stringify(next), `session:${id}`));
      const ins = this.db.prepare('INSERT INTO turns VALUES(?,?,?)');
      for (const t of add) ins.run(id, t.seq, seal(key, JSON.stringify(t), `turn:${id}:${t.seq}`));
      return { id, ...next, added: add };
    });
  }
  turns(bank, sessionId, { from = 0, limit = 1e6 } = {}) {
    const row = this.bankRow(bank);
    return this.db.prepare('SELECT t.seq, t.body FROM turns t JOIN sessions s ON s.id=t.session WHERE s.bank=? AND t.session=? AND t.seq>=? ORDER BY t.seq LIMIT ?').all(row.id, sessionId, from, limit).map((r) => JSON.parse(open(this.bankKey(row), r.body, `turn:${sessionId}:${r.seq}`)));
  }
  dropTurn(sessionId, seq) { this.db.prepare('DELETE FROM turns WHERE session=? AND seq=?').run(sessionId, seq); }
  dropSession(bank, sessionId) { const row = this.bankRow(bank); return row ? this.db.prepare('DELETE FROM sessions WHERE id=? AND bank=?').run(sessionId, row.id).changes > 0 : false; }

  // ---- audit log: a keyed hash chain. Entries carry ids and counts, never memory text. ----
  audit(op, detail = {}) {
    const run = () => {
      const last = this.db.prepare('SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1').get();
      const seq = (last?.seq ?? 0) + 1;
      const body = seal(this.auditKey, JSON.stringify({ at: new Date().toISOString(), op, ...detail }), `audit:${seq}`);
      const hash = hmac(this.auditKey, Buffer.concat([Buffer.from(`${seq}:${last?.hash ?? GENESIS}:`), body]));
      this.db.prepare('INSERT INTO audit VALUES(?,?,?)').run(seq, body, hash);
      this.anchorDirty = { seq, hash };
    };
    this.inTx ? run() : this.tx(run);
  }

  anchorFile() { return path.join(this.dirs.config, 'audit.anchor'); }

  // Kept outside the data folder: swapping in an older database leaves the anchor pointing past its end.
  writeAnchor() {
    const { seq, hash } = this.anchorDirty;
    this.anchorDirty = null;
    try {
      const cur = this.readAnchor();
      if (cur && cur.seq > seq) return;
      writePrivate(this.anchorFile(), JSON.stringify({ seq, hash, mac: hmac(this.auditKey, `anchor:${seq}:${hash}`) }));
    } catch { /* a missing anchor update is caught by verify(), not worth failing a write */ }
  }

  readAnchor() {
    if (!fs.existsSync(this.anchorFile())) return null;
    try {
      const a = JSON.parse(fs.readFileSync(this.anchorFile(), 'utf8'));
      return safeEqual(a.mac, hmac(this.auditKey, `anchor:${a.seq}:${a.hash}`)) ? a : { seq: -1, forged: true };
    } catch { return { seq: -1, forged: true }; }
  }

  auditTail(n = 50) {
    return this.db.prepare('SELECT * FROM audit ORDER BY seq DESC LIMIT ?').all(n)
      .map((r) => ({ seq: r.seq, ...JSON.parse(open(this.auditKey, r.body, `audit:${r.seq}`)) }));
  }

  verify() { return this.snapshot(() => this.verifyNow()); }

  verifyNow() {
    const problems = [];
    let prev = GENESIS;
    let expect = 1;
    const anchor = this.readAnchor();
    let anchorSeen = false;
    for (const r of this.db.prepare('SELECT * FROM audit ORDER BY seq').all()) {
      if (r.seq !== expect) { problems.push(`audit entries ${expect} to ${r.seq - 1} are missing`); expect = r.seq; }
      const h = hmac(this.auditKey, Buffer.concat([Buffer.from(`${r.seq}:${prev}:`), Buffer.from(r.body)]));
      if (!safeEqual(h, r.hash)) problems.push(`audit entry ${r.seq} was changed`);
      if (anchor && r.seq === anchor.seq) { anchorSeen = true; if (!safeEqual(r.hash, anchor.hash)) problems.push('the audit log does not match its anchor'); }
      prev = r.hash;
      expect++;
    }
    if (anchor?.forged) problems.push('the audit anchor was changed');
    else if (anchor && !anchorSeen) problems.push(`the audit log ends before entry ${anchor.seq}: an older database was put back, or the log was cut`);
    else if (!anchor && expect > 1) problems.push('the audit anchor is missing');
    let records = 0;
    for (const row of this.db.prepare('SELECT * FROM banks').all()) {
      try {
        const b = this.decodeBank(row);
        if (this.nameTag(b.name) !== row.name_tag) problems.push(`bank ${row.id}: name does not match`);
        const digest = Buffer.alloc(32);
        for (const r of this.db.prepare('SELECT id, body FROM records WHERE bank=?').all(row.id)) {
          records++;
          xor(digest, rowHash(r.id, r.body));
          try { open(this.bankKey(row), r.body, `rec:${row.id}:${r.id}`); } catch { problems.push(`record ${r.id} failed its integrity check`); }
        }
        for (const x of this.db.prepare('SELECT id, body FROM sessions WHERE bank=?').all(row.id)) { try { open(this.bankKey(row), x.body, `session:${x.id}`); this.turns(b.name, x.id); } catch { problems.push(`session ${x.id} failed its integrity check`); } }
        if (digest.toString('hex') !== (b.digest ?? GENESIS)) problems.push(`bank ${row.id}: rows were removed or replaced`);
      } catch { problems.push(`bank ${row.id} failed its integrity check`); }
    }
    return { ok: problems.length === 0, problems, auditEntries: expect - 1, records };
  }

  close() { this.db.close(); this.master.fill(0); this.auditKey.fill(0); for (const k of this.keys.values()) k.fill(0); }
}
