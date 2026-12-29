// Optional HTTP API and dashboard. Off unless you run "forgetmeknot serve".
// Listens on this machine only, needs a token for everything, and checks the Host and Origin headers
// so a web page you visit cannot reach it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import https from 'node:https';
import { randomId, safeEqual, sha256 } from './crypto.js';
import { TRUST } from './defense.js';
import { bringIn } from './bring.js';
import { saveSession } from './hooks.js';
import { connected } from './install.js';
import { proxy } from './proxy.js';
import { mcpHandler } from './mcp.js';

const LEVEL = { read: 0, write: 1, admin: 2 };
const MAX_BODY = 12 << 20, MAX_UPLOAD = 100 << 20;
const fail = (status, message) => Object.assign(new Error(message), { status });

export function createToken(store, { name, access = 'read', banks = ['*'], days } = {}) {
  if (!Object.hasOwn(LEVEL, access)) throw new Error('access is read, write or admin');
  if (access === 'admin' && !banks.includes('*')) throw new Error('an admin token covers every bank. Use write for a single bank.');
  const token = `fmk_${crypto.randomBytes(32).toString('base64url')}`;
  const entry = { id: randomId(4), name: String(name ?? access).slice(0, 60), hash: sha256(token), access, banks, created: new Date().toISOString(), ...(days ? { expires: new Date(Date.now() + days * 864e5).toISOString() } : {}) };
  store.writeConfig({ tokens: [...(store.config.tokens ?? []), entry] });
  store.audit('token.create', { token: entry.id, access });
  return { token, ...entry, hash: undefined };
}
export function revokeToken(store, id) {
  const left = (store.config.tokens ?? []).filter((t) => t.id !== id);
  const hit = left.length !== (store.config.tokens ?? []).length;
  if (hit) { store.writeConfig({ tokens: left }); store.audit('token.revoke', { token: id }); }
  return hit;
}

const int = (v, d) => { const n = parseInt(v); return Number.isFinite(n) && n >= 0 ? n : d; };
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const q = (u, keys) => Object.fromEntries(keys.filter((k) => u.searchParams.has(k)).map((k) => [k, u.searchParams.get(k)]));

// [method, path, access, handler, summary]. {bank} is checked against the token before the handler runs.
const ROUTES = [
  ['GET', '/v1/banks', 'read', (m, { can }) => m.listBanks().filter((b) => can(b.name)), 'List banks'],
  ['POST', '/v1/banks', 'admin', (m, { body }) => m.createBank(body.name, pick(body, ['template', 'mission', 'directives', 'disposition', 'retentionDays', 'defense', 'names', 'types', 'sort', 'sessionDays'])), 'Create a bank'],
  ['GET', '/v1/banks/{bank}', 'read', (m, { bank }) => ({ ...m.publicBank(m.need(bank).bank), version: m.need(bank).version, stats: m.stats(bank) }), 'Show a bank'],
  ['PATCH', '/v1/banks/{bank}', 'admin', (m, { bank, body }) => m.updateBank(bank, pick(body, ['mission', 'directives', 'disposition', 'retentionDays', 'defense', 'names', 'types', 'sort', 'sessionDays'])), 'Change a bank'],
  ['DELETE', '/v1/banks/{bank}', 'admin', (m, { bank }) => ({ deleted: m.deleteBank(bank) }), 'Delete a bank and its key'],
  ['POST', '/v1/banks/{bank}/retain', 'write', async (m, { bank, body, cap }) => {
    m.need(bank);
    const items = Array.isArray(body.items) ? body.items : [body];
    if (items.length > 500) throw fail(413, 'at most 500 items');
    const out = [];
    for (const i of items) out.push(await m.retain(bank, { ...pick(i, ['content', 'context', 'timestamp', 'tags', 'metadata', 'documentId', 'updateMode', 'type', 'names', 'keep', 'dryRun']), source: cap(i.source) }));
    return Array.isArray(body.items) ? { results: out } : out[0];
  }, 'Store memories'],
  ['POST', '/v1/banks/{bank}/recall', 'read', (m, { bank, body }) => m.recall(bank, body.query, pick(body, ['types', 'tags', 'tagsMatch', 'since', 'until', 'maxTokens', 'limit', 'budget', 'minTrust', 'includeExternal', 'trace', 'tagGroups', 'asOf', 'minScore', 'include', 'deep', 'dedup', 'includeUntagged'])), 'Search memories'],
  ['POST', '/v1/banks/{bank}/reflect', 'read', (m, { bank, body }) => m.reflect(bank, body.query, pick(body, ['maxTokens', 'minTrust', 'tags', 'schema', 'includeExternal'])), 'Answer from memories'],
  ['GET', '/v1/banks/{bank}/memories', 'read', (m, { bank, url }) => { const p = q(url, ['type', 'tag', 'q', 'offset', 'limit', 'folded', 'source']); return m.list(bank, { ...p, folded: p.folded === '1', offset: Math.max(0, parseInt(p.offset) || 0), limit: Math.max(1, parseInt(p.limit) || 50) }); }, 'Browse memories'],
  ['GET', '/v1/banks/{bank}/memories/{id}', 'read', (m, { bank, id }) => m.checkMoved(bank, [m.get(bank, id)])[0], 'Show a memory with its evidence'],
  ['POST', '/v1/banks/{bank}/forget', 'write', (m, { bank, body }) => m.forget(bank, pick(body, ['ids', 'document', 'entity', 'tag', 'before'])), 'Delete memories'],
  ['GET', '/v1/banks/{bank}/pages', 'read', (m, { bank }) => m.listPages(bank), 'List pages'],
  ['GET', '/v1/banks/{bank}/pages/{id}', 'read', (m, { bank, id, url }) => m.getPage(bank, id, { refresh: url.searchParams.get('refresh') === '1' }), 'Read a page'],
  ['PUT', '/v1/banks/{bank}/pages/{id}', 'write', (m, { bank, id, body, level }) => m.setPage(bank, id, pick(body, level === 2 ? ['question', 'pinned', 'minTrust', 'trigger', 'tags', 'maxTokens'] : ['question', 'trigger', 'tags', 'maxTokens'])), 'Create or change a page'],
  ['DELETE', '/v1/banks/{bank}/pages/{id}', 'write', (m, { bank, id }) => ({ deleted: m.deletePage(bank, id) }), 'Delete a page'],
  ['GET', '/v1/banks/{bank}/knowledge', 'read', (m, { bank }) => m.listKnowledge(bank), 'List documents'],
  ['POST', '/v1/banks/{bank}/knowledge', 'write', (m, { bank, body, cap }) => { m.need(bank); return m.addKnowledge(bank, { ...pick(body, ['title', 'text', 'uri', 'tags']), source: cap(body.source) }); }, 'Add a document'],
  ['GET', '/v1/banks/{bank}/entities', 'read', (m, { bank }) => m.entities(bank), 'List names and links'],
  ['GET', '/v1/banks/{bank}/quarantine', 'admin', (m, { bank }) => m.quarantine(bank), 'List held memories'],
  ['POST', '/v1/banks/{bank}/quarantine/release', 'admin', (m, { bank, body }) => { if (!Array.isArray(body.ids)) throw fail(400, 'ids is required'); return m.release(bank, body.ids); }, 'Release held memories'],
  ['GET', '/v1/audit', 'admin', (m, { url }) => m.store.auditTail(Math.min(500, parseInt(url.searchParams.get('limit')) || 100)), 'Read the audit log'],
  ['GET', '/v1/verify', 'admin', (m) => m.store.verify(), 'Check integrity'],
  ['GET', '/v1/banks/{bank}/overview', 'read', (m, { bank }) => m.overview(bank), 'The state of a bank at a glance'],
  ['GET', '/v1/banks/{bank}/graph', 'read', (m, { bank, url }) => m.graph(bank, { limit: int(url.searchParams.get('limit'), 120), asOf: url.searchParams.get('asOf') ?? undefined, minTrust: url.searchParams.get('minTrust') ?? undefined }), 'Names and how they connect'],
  ['GET', '/v1/banks/{bank}/about', 'read', (m, { bank, url }) => m.about(bank, url.searchParams.get('name') ?? ''), 'Everything about one name'],
  ['POST', '/v1/banks/{bank}/names/join', 'admin', (m, { bank, body }) => { if (typeof body.keep !== 'string' || !Array.isArray(body.others)) throw fail(400, 'keep and others are required'); return m.joinNames(bank, body.keep, body.others); }, 'Join spellings of one name'],
  ['GET', '/v1/banks/{bank}/profile', 'read', (m, { bank }) => m.profile(bank), 'Lasting facts and what is recent'],
  ['GET', '/v1/banks/{bank}/review', 'admin', (m, { bank }) => m.review(bank), 'What needs a person'],
  ['GET', '/v1/banks/{bank}/file', 'read', (m, { bank, url }) => m.forFile(bank, url.searchParams.get('path') ?? ''), 'Notes about a file'],
  ['PATCH', '/v1/banks/{bank}/memories/{id}', 'write', (m, { bank, id, body, cap }) => { let r; if (body.text !== undefined) r = m.edit(bank, id, body.text, { source: cap() }); if (body.pinned !== undefined) { if (cap() !== 'user') throw fail(403, 'only an admin token can pin'); r = m.pin(bank, id, !!body.pinned); } return r ?? m.get(bank, id); }, 'Correct or pin a memory'],
  ['POST', '/v1/banks/{bank}/memories/{id}/confirm', 'admin', (m, { bank, id }) => m.confirm(bank, id), 'Say a memory is still right'],
  ['POST', '/v1/banks/{bank}/memories/{id}/accept', 'admin', (m, { bank, id }) => m.accept(bank, id), 'Take the other side of a disagreement'],
  ['POST', '/v1/banks/{bank}/retire', 'admin', (m, { bank, body }) => { if (!Array.isArray(body.ids)) throw fail(400, 'ids is required'); return m.retire(bank, body.ids, { reason: body.reason }); }, 'Set memories aside'],
  ['POST', '/v1/banks/{bank}/restore', 'admin', (m, { bank, body }) => { if (!Array.isArray(body.ids)) throw fail(400, 'ids is required'); return m.restore(bank, body.ids); }, 'Bring memories back'],
  ['GET', '/v1/banks/{bank}/retired', 'admin', (m, { bank }) => m.retired(bank), 'List memories set aside'],
  ['GET', '/v1/banks/{bank}/pause', 'read', (m, { bank }) => m.offRecord(bank), 'Is this bank off the record?'],
  ['POST', '/v1/banks/{bank}/pause', 'admin', (m, { bank, body }) => (body.on === false ? m.resume(bank) : m.pause(bank, pick(body, ['hours', 'notes']))), 'Go off the record, or back on it'],
  ['GET', '/v1/banks/{bank}/recap', 'read', (m, { bank, url }) => m.recap(bank, { days: int(url.searchParams.get('days'), 7), until: url.searchParams.get('until') ?? undefined }), 'What happened lately'],
  ['GET', '/v1/banks/{bank}/tasks', 'read', (m, { bank, url }) => m.tasks(bank, { all: url.searchParams.get('all') === '1' }), 'List tasks'],
  ['POST', '/v1/banks/{bank}/tasks', 'write', (m, { bank, body, cap }) => { m.need(bank); return m.setTask(bank, pick(body, ['id', 'text', 'state', 'needs', 'note', 'weight']), { source: cap() }); }, 'Add or change a task'],
  ['DELETE', '/v1/banks/{bank}/tasks/{id}', 'admin', (m, { bank, id }) => m.dropTask(bank, id), 'Delete a task'],
  ['GET', '/v1/banks/{bank}/lookalikes', 'admin', (m, { bank }) => m.lookalikes(bank), 'Names that may be one'],
  ['POST', '/v1/banks/{bank}/names/apart', 'admin', (m, { bank, body }) => m.notSame(bank, String(body.a ?? ''), String(body.b ?? '')), 'Say two names are not the same'],
  ['POST', '/v1/banks/{bank}/resort', 'admin', (m, { bank, job }) => job('sort memories', bank, async () => m.resort(bank)), 'Apply your categories to what is stored'],
  ['POST', '/v1/banks/{bank}/rename', 'admin', (m, { bank, body }) => m.renameBank(bank, body.to), 'Rename a bank'],
  ['GET', '/v1/model-calls', 'admin', (m) => [...(m.calls ?? [])].reverse(), 'Calls to models since the server started, without their text'],
  ['POST', '/v1/banks/{bank}/clear', 'admin', (m, { bank, body }) => m.clear(bank, pick(body, ['type'])), 'Forget everything, or one type'],
  ['GET', '/v1/banks/{bank}/tags', 'read', (m, { bank, url }) => m.tags(bank, { q: url.searchParams.get('q') ?? undefined }), 'List tags'],
  ['GET', '/v1/banks/{bank}/documents', 'read', (m, { bank }) => m.sources(bank), 'List what memories came from'],
  ['GET', '/v1/banks/{bank}/documents/{id}', 'read', (m, { bank, id }) => m.document(bank, id), 'Read a document'],
  ['PATCH', '/v1/banks/{bank}/documents/{id}', 'write', (m, { bank, id, body }) => m.tagDocument(bank, id, pick(body, ['tags', 'add', 'remove'])), 'Change the tags of a document'],
  ['DELETE', '/v1/banks/{bank}/documents/{id}', 'write', (m, { bank, id }) => m.forget(bank, { document: id }), 'Forget a document'],
  ['POST', '/v1/banks/{bank}/web', 'admin', (m, { bank, body, job }) => job('web page', bank, () => m.addPageFromWeb(bank, body.url, pick(body, ['title', 'tags']))), 'Read a public web page'],
  ['POST', '/v1/banks/{bank}/import', 'admin', (m, { bank, body, job }) => { if (typeof body.text !== 'string') throw fail(400, 'text is required'); return job('import', bank, () => bringIn(m, bank, body.text, { trusted: body.trusted === true })); }, 'Bring in an export from another app'],
  ['GET', '/v1/banks/{bank}/tree', 'read', (m, { bank }) => m.pageTree(bank), 'Pages by folder'],
  ['GET', '/v1/banks/{bank}/pages/{id}/history', 'read', (m, { bank, id }) => m.pageHistory(bank, id), 'Earlier versions of a page'],
  ['POST', '/v1/banks/{bank}/pages/{id}/move', 'write', (m, { bank, id, body }) => m.movePage(bank, id, body.to), 'Rename a page'],
  ['POST', '/v1/banks/{bank}/pages/{id}/clear', 'write', (m, { bank, id }) => m.clearPage(bank, id), 'Empty a page'],
  ['POST', '/v1/banks/{bank}/refresh', 'write', (m, { bank, job }) => job('refresh pages', bank, () => m.refreshPages(bank, { force: true })), 'Rebuild every page'],
  ['POST', '/v1/banks/{bank}/page-search', 'read', (m, { bank, body }) => m.searchPages(bank, body.query), 'Search pages'],
  ['GET', '/v1/banks/{bank}/sessions', 'read', (m, { bank, url }) => m.sessions(bank, { limit: int(url.searchParams.get('limit'), 100) }), 'List conversations'],
  ['GET', '/v1/banks/{bank}/sessions/{id}', 'read', (m, { bank, id, url }) => m.session(bank, id, { from: int(url.searchParams.get('from'), 0), limit: Math.min(int(url.searchParams.get('limit'), 200), 1000) }), 'Read a conversation'],
  ['POST', '/v1/banks/{bank}/sessions/{id}/turns', 'write', async (m, { bank, id, body, cap }) => {
    m.need(bank);
    const r = m.addTurns(bank, id, body.turns, pick(body, ['title', 'project']));
    // Set "learn" on the last call of a conversation, or every few turns, to turn it into memories.
    if (body.learn) { const t = m.session(bank, id, { limit: 1e5 }).turns; const said = (role) => t.filter((x) => x.role === role).map((x) => x.text); r.learned = await saveSession(m, bank, { user: said('user'), agent: said('assistant'), repo: [] }, id, { cap: cap() }); }
    return r;
  }, 'Add turns to a conversation'],
  ['DELETE', '/v1/banks/{bank}/sessions/{id}', 'write', (m, { bank, id, url }) => m.deleteSession(bank, id, { memories: url.searchParams.get('memories') === '1' }), 'Delete a conversation'],
  ['POST', '/v1/banks/{bank}/session-search', 'read', (m, { bank, body }) => m.searchSessions(bank, body.query, pick(body, ['role', 'session', 'since', 'until', 'limit'])), 'Search conversations'],
  ['POST', '/v1/banks/{bank}/export', 'admin', (m, { bank, body }) => { if (typeof body.passphrase !== 'string') throw fail(400, 'a passphrase is required'); return { file: m.exportBank(bank, { passphrase: body.passphrase }) }; }, 'Encrypted export'],
  ['GET', '/v1/jobs', 'write', (m, { jobs, can }) => [...jobs.values()].filter((j) => can(j.bank)).map(({ run: _r, ...j }) => j).reverse(), 'List long tasks'],
  ['GET', '/v1/jobs/{id}', 'write', (m, { jobs, id, can }) => { const j = jobs.get(id); if (!j || !can(j.bank)) throw fail(404, 'no such task'); const { run: _r, ...x } = j; return x; }, 'Show a long task'],
  ['DELETE', '/v1/jobs/{id}', 'write', (m, { jobs, id, can }) => { const j = jobs.get(id); if (!j || !can(j.bank)) throw fail(404, 'no such task'); if (j.state !== 'waiting') throw fail(409, 'only a task that has not started can be cancelled'); j.state = 'cancelled'; delete j.run; return { cancelled: true }; }, 'Cancel a waiting task'],
  ['GET', '/v1/setup', 'admin', (m) => setup(m), 'Models, tokens and agents in use'],
  ['POST', '/v1/tokens', 'admin', (m, { body }) => createToken(m.store, pick(body, ['name', 'access', 'banks', 'days'])), 'Create a token'],
  ['DELETE', '/v1/tokens/{id}', 'admin', (m, { id }) => ({ revoked: revokeToken(m.store, id) }), 'Revoke a token'],
  ['GET', '/openapi.json', 'read', () => openapi(), 'This description'],
].map(([method, path, access, run, summary]) => ({ method, path, access, run, summary, re: new RegExp(`^${path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`) }));

export function openapi() {
  const paths = {};
  for (const r of ROUTES) (paths[r.path] ??= {})[r.method.toLowerCase()] = { summary: r.summary, 'x-access': r.access, parameters: [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } })), ...(['POST', 'PUT', 'PATCH'].includes(r.method) ? { requestBody: { content: { 'application/json': { schema: { type: 'object' } } } } } : {}), responses: { 200: { description: 'OK' } } };
  return { openapi: '3.1.0', info: { title: 'forgetmeknot', version: '1' }, components: { securitySchemes: { token: { type: 'http', scheme: 'bearer' } } }, security: [{ token: [] }], paths };
}

const setup = (m) => {
  const c = m.store.config;
  const of = (x) => (x ? { provider: x.provider, model: x.model, keyFrom: x.apiKeyEnv } : null);
  return { data: m.store.file, key: m.store.keySource, model: c.llm ? { ...of(c.llm), sees: !!c.llm.sees } : null, embedder: of(c.embedder), hears: of(c.ears), proxy: of(c.proxy), webhooks: (c.webhooks ?? []).map((w) => new URL(w.url).host), tokens: (c.tokens ?? []).map(({ hash: _h, ...t }) => t), agents: connected() };
};

// The app is a fixed list of files read once at start. Nothing outside src/ui can be asked for.
const UI = new URL('./ui/', import.meta.url);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const FILES = new Map(fs.readdirSync(UI).filter((f) => TYPES[path.extname(f)]).map((f) => { const data = fs.readFileSync(new URL(f, UI)); return [f === 'index.html' ? '/' : `/ui/${f}`, { data, type: TYPES[path.extname(f)], tag: `"${sha256(data).slice(0, 20)}"` }]; }));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'";

/** `inContainer` allows plain HTTP on every address of a container. Publish its port on 127.0.0.1 only. */
export function createServer(memory, { host = '127.0.0.1', port = 7433, publicHost, tls, inContainer = false } = {}) {
  const local = ['127.0.0.1', '::1', 'localhost'].includes(host);
  if (!local && !tls && !inContainer) throw new Error('listening beyond this machine needs --tls-cert and --tls-key');
  const fails = new Map();
  // Long tasks run one at a time. The list lives in memory only.
  const jobs = new Map();
  let line = Promise.resolve();
  const job = (what, bank, run) => {
    memory.need(bank);
    if ([...jobs.values()].filter((j) => j.state === 'waiting').length > 200) throw fail(429, 'too many waiting tasks');
    const j = { id: randomId(8), what, bank, state: 'waiting', created: new Date().toISOString(), run };
    jobs.set(j.id, j);
    for (const [k, x] of jobs) if (jobs.size > 500 && ['done', 'failed', 'cancelled'].includes(x.state)) jobs.delete(k);
    line = line.then(async () => {
      if (j.state !== 'waiting') return;
      j.state = 'running';
      const go = j.run; delete j.run;
      try { j.result = await go(); j.state = 'done'; } catch (e) { j.state = 'failed'; j.error = e.constructor === Error ? e.message : 'something went wrong'; if (e.constructor !== Error) console.error(e); }
      j.finished = new Date().toISOString();
    });
    return { id: j.id, state: j.state, what };
  };
  const count = { requests: 0, errors: 0, denied: 0, byRoute: {} };

  const auth = (req) => {
    const ip = req.socket.remoteAddress;
    const f = fails.get(ip);
    if (f && f.until < Date.now()) fails.delete(ip); else if (f && f.n >= 20) throw fail(429, 'too many failed attempts, wait a minute');
    const given = /^Bearer (\S{1,200})$/.exec(req.headers.authorization ?? '')?.[1] ?? (req.url.startsWith('/proxy/') ? req.headers['x-api-key'] : undefined);
    const hash = given ? sha256(given) : '';
    let found = null;
    memory.store.config = memory.store.readConfig(); // a revoked token stops working at once
    for (const t of memory.store.config.tokens ?? []) if (safeEqual(t.hash, hash) && !(t.expires && Date.parse(t.expires) < Date.now())) found = t;
    if (!found) {
      count.denied++;
      const cur = fails.get(ip) ?? { n: 0, until: Date.now() + 60_000 };
      cur.n++;
      if (fails.size < 10_000) fails.set(ip, cur);
      throw fail(401, 'a valid token is required');
    }
    return found;
  };

  const readRaw = (req) => new Promise((resolve, reject) => {
    if (+req.headers['content-length'] > MAX_UPLOAD) return reject(fail(413, 'the file is over 100 MB'));
    const parts = [];
    let size = 0;
    req.on('data', (d) => { size += d.length; if (size > MAX_UPLOAD) { reject(fail(413, 'the file is over 100 MB')); req.pause(); } else parts.push(d); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
  const readBody = (req) => new Promise((resolve, reject) => {
    if (+req.headers['content-length'] > MAX_BODY) return reject(fail(413, 'the request is too large'));
    const parts = [];
    let size = 0;
    req.on('data', (d) => { size += d.length; if (size > MAX_BODY) { reject(fail(413, 'the request is too large')); req.pause(); } else parts.push(d); });
    req.on('end', () => {
      if (!size) return resolve({});
      if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return reject(fail(415, 'send application/json'));
      try { const b = JSON.parse(Buffer.concat(parts).toString()); b && typeof b === 'object' ? resolve(b) : reject(fail(400, 'send a JSON object')); } catch { reject(fail(400, 'the body is not valid JSON')); }
    });
    req.on('error', reject);
  });

  const handler = async (req, res) => {
    count.requests++;
    const send = (status, body, type = 'application/json') => {
      const data = Buffer.from(type === 'application/json' ? JSON.stringify(body) : body);
      res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'content-length': data.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin', 'cross-origin-opener-policy': 'same-origin', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'", ...(tls ? { 'strict-transport-security': 'max-age=31536000' } : {}), ...(status >= 400 ? { connection: 'close' } : {}) });
      res.end(req.method === 'HEAD' ? undefined : data);
    };
    try {
      const actual = server.address()?.port ?? port;
      const hosts = [...['localhost', '127.0.0.1', '[::1]'].map((h) => `${h}:${actual}`), ...(publicHost ? [publicHost, `${publicHost}:${actual}`] : [])];
      const given = String(req.headers.host ?? '').toLowerCase();
      if (!hosts.includes(given)) throw fail(421, 'unknown host'); // stops DNS rebinding
      const origin = req.headers.origin;
      if (origin && origin !== `${tls ? 'https' : 'http'}://${given}`) throw fail(403, 'cross-origin requests are not allowed');
      if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) throw fail(403, 'cross-origin requests are not allowed');
      const url = new URL(req.url, `http://${given}`);
      const file = req.method === 'GET' && FILES.get(url.pathname);
      if (file) {
        const head = { 'content-type': file.type.startsWith('font') ? file.type : `${file.type}; charset=utf-8`, etag: file.tag, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin', 'cross-origin-opener-policy': 'same-origin', 'content-security-policy': CSP, ...(tls ? { 'strict-transport-security': 'max-age=31536000' } : {}) };
        if (req.headers['if-none-match'] === file.tag) { res.writeHead(304, head); return res.end(); }
        res.writeHead(200, { ...head, 'content-length': file.data.length });
        return res.end(file.data);
      }
      if (req.method === 'GET' && url.pathname === '/healthz') return send(200, { ok: true });

      const token = auth(req);
      const level = LEVEL[token.access];
      const can = (b) => token.banks.includes('*') || token.banks.includes(b);
      // An API caller is a program. Only an admin token may speak for the user.
      const cap = (s = level === 2 ? 'user' : 'agent') => { if (!Object.hasOwn(TRUST, s)) throw fail(400, 'source must be external, repo, agent or user'); if (TRUST[s] > TRUST.agent && level < 2) throw fail(403, 'this token cannot store memories as "user"'); return s; };

      if (req.method === 'GET' && url.pathname === '/metrics') {
        const lines = [`forgetmeknot_requests_total ${count.requests}`, `forgetmeknot_errors_total ${count.errors}`, `forgetmeknot_denied_total ${count.denied}`, `forgetmeknot_jobs_waiting ${[...jobs.values()].filter((j) => j.state === 'waiting').length}`, ...memory.listBanks().filter((b) => can(b.name)).map((b) => { const x = memory.stats(b.name); return `forgetmeknot_memories{bank="${b.name}"} ${x.facts + x.observations + x.knowledge}\nforgetmeknot_held{bank="${b.name}"} ${x.quarantined}`; }), ...Object.entries(count.byRoute).map(([k, v]) => `forgetmeknot_route_seconds_sum{route="${k}"} ${v.s.toFixed(4)}\nforgetmeknot_route_seconds_count{route="${k}"} ${v.n}`)];
        return send(200, `${lines.join('\n')}\n`, 'text/plain');
      }
      const mcp = /^\/mcp\/([^/]+)$/.exec(url.pathname);
      if (mcp) {
        const bank = decodeURIComponent(mcp[1]);
        if (!can(bank)) throw fail(403, 'this token does not cover that bank');
        if (req.method !== 'POST') throw fail(405, 'use POST');
        memory.need(bank);
        const r = await mcpHandler(memory, bank, { readOnly: level < 1 })(await readBody(req));
        return r ? send(200, r) : (res.writeHead(202), res.end());
      }
      const px = /^\/proxy\/([^/]+)\/v1\/(chat\/completions|messages)$/.exec(url.pathname);
      if (px) {
        const bank = decodeURIComponent(px[1]);
        if (!can(bank)) throw fail(403, 'this token does not cover that bank');
        if (level < 1) throw fail(403, 'this needs write access');
        if (req.method !== 'POST') throw fail(405, 'use POST');
        memory.need(bank);
        return await proxy(memory, bank, px[2] === 'messages' ? 'messages' : 'chat', await readBody(req), res, { source: cap(), save: true, headers: req.headers });
      }
      const up = /^\/v1\/banks\/([^/]+)\/files$/.exec(url.pathname);
      if (up && req.method === 'POST') {
        const bank = decodeURIComponent(up[1]);
        if (!can(bank)) throw fail(403, 'this token does not cover that bank');
        if (level < 1) throw fail(403, 'this needs write access');
        memory.need(bank);
        const name = path.basename(url.searchParams.get('name') ?? '').slice(0, 200);
        if (!name) throw fail(400, 'say the file name with ?name=');
        const source = cap(url.searchParams.get('source') ?? undefined);
        const tags = url.searchParams.getAll('tag');
        const data = await readRaw(req);
        return send(202, job(name, bank, () => memory.addFile(bank, name, { data, source, tags: tags.length ? tags : undefined })));
      }
      let route = null, groups = null;
      for (const r of ROUTES) { const m = r.re.exec(url.pathname); if (m && r.method === req.method) { route = r; groups = m.groups ?? {}; break; } }
      if (!route) throw fail(404, 'not found');
      if (level < LEVEL[route.access]) throw fail(403, `this needs ${route.access} access`);
      const p = {};
      for (const [k, v] of Object.entries(groups)) { try { p[k] = decodeURIComponent(v); } catch { throw fail(400, 'bad address'); } }
      if (p.bank !== undefined && !can(p.bank)) throw fail(403, 'this token does not cover that bank');
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
      // Send the same Idempotency-Key again after a lost answer and nothing is done twice.
      const again = req.headers['idempotency-key'];
      const once = again && p.bank && route.access !== 'read' ? `once:${sha256(`${token.id} ${route.path} ${again}`).slice(0, 24)}` : null;
      if (once) { const was = memory.store.getSide(p.bank, once); if (was) { if (was.body !== sha256(JSON.stringify(body))) throw fail(409, 'this key was used for a different request'); return send(200, was.out); } }
      const t = performance.now();
      const out = await route.run(memory, { ...p, body, url, can, cap, level, job, jobs });
      const c = (count.byRoute[`${route.method} ${route.path}`] ??= { s: 0, n: 0 });
      c.s += (performance.now() - t) / 1000; c.n++;
      if (once) { memory.store.setSide(p.bank, once, { body: sha256(JSON.stringify(body)), out, at: Date.now() }); memory.store.trimSide(p.bank, 'once:', 1000); }
      send(200, out);
    } catch (e) {
      count.errors++;
      if (res.headersSent) return res.destroy();
      // Messages with a status are ours. A plain Error from the engine is a bad argument. Anything else stays private.
      const status = e.status ?? (e.constructor === Error ? 400 : 500);
      if (status === 500) console.error(e);
      send(status, { error: status === 500 ? 'internal error' : e.message });
    }
  };
  const opts = { requestTimeout: 120_000, headersTimeout: 10_000, maxHeaderSize: 16 << 10 };
  const server = tls ? https.createServer({ ...opts, ...tls, minVersion: 'TLSv1.2' }, handler) : http.createServer(opts, handler);
  server.maxConnections = 200;
  // Pages that refresh hourly or daily, and conversations that are past their date
  const tick = setInterval(async () => { for (const b of memory.listBanks()) { try { await memory.refreshPages(b.name); memory.expireSessions(b.name); } catch (e) { console.error(e.message); } } }, 600_000);
  tick.unref();
  server.on('close', () => clearInterval(tick));
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => resolve(server)); });
}
