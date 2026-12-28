// Optional HTTP API and dashboard. Off unless you run "forgetmeknot serve".
// Listens on this machine only, needs a token for everything, and checks the Host and Origin headers
// so a web page you visit cannot reach it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { randomId, safeEqual, sha256 } from './crypto.js';
import { TRUST } from './defense.js';
import { mcpHandler } from './mcp.js';

const LEVEL = { read: 0, write: 1, admin: 2 };
const MAX_BODY = 12 << 20;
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

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const q = (u, keys) => Object.fromEntries(keys.filter((k) => u.searchParams.has(k)).map((k) => [k, u.searchParams.get(k)]));

// [method, path, access, handler, summary]. {bank} is checked against the token before the handler runs.
const ROUTES = [
  ['GET', '/v1/banks', 'read', (m, { can }) => m.listBanks().filter((b) => can(b.name)), 'List banks'],
  ['POST', '/v1/banks', 'admin', (m, { body }) => m.createBank(body.name, pick(body, ['template', 'mission', 'directives', 'disposition', 'retentionDays', 'defense'])), 'Create a bank'],
  ['GET', '/v1/banks/{bank}', 'read', (m, { bank }) => ({ ...m.publicBank(m.need(bank).bank), stats: m.stats(bank) }), 'Show a bank'],
  ['PATCH', '/v1/banks/{bank}', 'admin', (m, { bank, body }) => m.updateBank(bank, pick(body, ['mission', 'directives', 'disposition', 'retentionDays', 'defense'])), 'Change a bank'],
  ['DELETE', '/v1/banks/{bank}', 'admin', (m, { bank }) => ({ deleted: m.deleteBank(bank) }), 'Delete a bank and its key'],
  ['POST', '/v1/banks/{bank}/retain', 'write', async (m, { bank, body, cap }) => {
    m.need(bank);
    const items = Array.isArray(body.items) ? body.items : [body];
    if (items.length > 500) throw fail(413, 'at most 500 items');
    const out = [];
    for (const i of items) out.push(await m.retain(bank, { ...pick(i, ['content', 'context', 'timestamp', 'tags', 'metadata', 'documentId', 'updateMode', 'type']), source: cap(i.source) }));
    return Array.isArray(body.items) ? { results: out } : out[0];
  }, 'Store memories'],
  ['POST', '/v1/banks/{bank}/recall', 'read', (m, { bank, body }) => m.recall(bank, body.query, pick(body, ['types', 'tags', 'tagsMatch', 'since', 'until', 'maxTokens', 'limit', 'budget', 'minTrust', 'includeExternal', 'trace'])), 'Search memories'],
  ['POST', '/v1/banks/{bank}/reflect', 'read', (m, { bank, body }) => m.reflect(bank, body.query, pick(body, ['maxTokens', 'minTrust', 'tags'])), 'Answer from memories'],
  ['GET', '/v1/banks/{bank}/memories', 'read', (m, { bank, url }) => { const p = q(url, ['type', 'tag', 'q', 'offset', 'limit', 'folded', 'source']); return m.list(bank, { ...p, folded: p.folded === '1', offset: Math.max(0, parseInt(p.offset) || 0), limit: Math.max(1, parseInt(p.limit) || 50) }); }, 'Browse memories'],
  ['GET', '/v1/banks/{bank}/memories/{id}', 'read', (m, { bank, id }) => m.get(bank, id), 'Show a memory with its evidence'],
  ['POST', '/v1/banks/{bank}/forget', 'write', (m, { bank, body }) => m.forget(bank, pick(body, ['ids', 'document', 'entity', 'tag', 'before'])), 'Delete memories'],
  ['GET', '/v1/banks/{bank}/pages', 'read', (m, { bank }) => m.listPages(bank), 'List pages'],
  ['GET', '/v1/banks/{bank}/pages/{id}', 'read', (m, { bank, id }) => m.getPage(bank, id), 'Read a page'],
  ['PUT', '/v1/banks/{bank}/pages/{id}', 'write', (m, { bank, id, body, level }) => m.setPage(bank, id, pick(body, level === 2 ? ['question', 'pinned', 'minTrust'] : ['question'])), 'Create or change a page'],
  ['DELETE', '/v1/banks/{bank}/pages/{id}', 'write', (m, { bank, id }) => ({ deleted: m.deletePage(bank, id) }), 'Delete a page'],
  ['GET', '/v1/banks/{bank}/knowledge', 'read', (m, { bank }) => m.listKnowledge(bank), 'List documents'],
  ['POST', '/v1/banks/{bank}/knowledge', 'write', (m, { bank, body, cap }) => { m.need(bank); return m.addKnowledge(bank, { ...pick(body, ['title', 'text', 'uri', 'tags']), source: cap(body.source) }); }, 'Add a document'],
  ['GET', '/v1/banks/{bank}/entities', 'read', (m, { bank }) => m.entities(bank), 'List names and links'],
  ['GET', '/v1/banks/{bank}/quarantine', 'admin', (m, { bank }) => m.quarantine(bank), 'List held memories'],
  ['POST', '/v1/banks/{bank}/quarantine/release', 'admin', (m, { bank, body }) => { if (!Array.isArray(body.ids)) throw fail(400, 'ids is required'); return m.release(bank, body.ids); }, 'Release held memories'],
  ['GET', '/v1/audit', 'admin', (m, { url }) => m.store.auditTail(Math.min(500, parseInt(url.searchParams.get('limit')) || 100)), 'Read the audit log'],
  ['GET', '/v1/verify', 'admin', (m) => m.store.verify(), 'Check integrity'],
  ['GET', '/openapi.json', 'read', () => openapi(), 'This description'],
].map(([method, path, access, run, summary]) => ({ method, path, access, run, summary, re: new RegExp(`^${path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`) }));

export function openapi() {
  const paths = {};
  for (const r of ROUTES) (paths[r.path] ??= {})[r.method.toLowerCase()] = { summary: r.summary, 'x-access': r.access, parameters: [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } })), ...(['POST', 'PUT', 'PATCH'].includes(r.method) ? { requestBody: { content: { 'application/json': { schema: { type: 'object' } } } } } : {}), responses: { 200: { description: 'OK' } } };
  return { openapi: '3.1.0', info: { title: 'forgetmeknot', version: '1' }, components: { securitySchemes: { token: { type: 'http', scheme: 'bearer' } } }, security: [{ token: [] }], paths };
}

const HTML = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8');
const hashOf = (tag) => [...HTML.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
const CSP = `default-src 'none'; script-src ${hashOf('script')}; style-src ${hashOf('style')}; connect-src 'self'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export function createServer(memory, { host = '127.0.0.1', port = 7433, publicHost, tls } = {}) {
  const local = ['127.0.0.1', '::1', 'localhost'].includes(host);
  if (!local && !tls) throw new Error('listening beyond this machine needs --tls-cert and --tls-key');
  const fails = new Map();
  const count = { requests: 0, errors: 0, denied: 0, byRoute: {} };

  const auth = (req) => {
    const ip = req.socket.remoteAddress;
    const f = fails.get(ip);
    if (f && f.until < Date.now()) fails.delete(ip); else if (f && f.n >= 20) throw fail(429, 'too many failed attempts, wait a minute');
    const given = /^Bearer (\S{1,200})$/.exec(req.headers.authorization ?? '')?.[1];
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
      res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'content-length': data.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin', 'cross-origin-opener-policy': 'same-origin', 'content-security-policy': type === 'text/html' ? CSP : "default-src 'none'; frame-ancestors 'none'", ...(tls ? { 'strict-transport-security': 'max-age=31536000' } : {}), ...(status >= 400 ? { connection: 'close' } : {}) });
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
      if (req.method === 'GET' && url.pathname === '/') return send(200, HTML, 'text/html');
      if (req.method === 'GET' && url.pathname === '/healthz') return send(200, { ok: true });

      const token = auth(req);
      const level = LEVEL[token.access];
      const can = (b) => token.banks.includes('*') || token.banks.includes(b);
      // An API caller is a program. Only an admin token may speak for the user.
      const cap = (s = level === 2 ? 'user' : 'agent') => { if (!Object.hasOwn(TRUST, s)) throw fail(400, 'source must be external, repo, agent or user'); if (TRUST[s] > TRUST.agent && level < 2) throw fail(403, 'this token cannot store memories as "user"'); return s; };

      if (req.method === 'GET' && url.pathname === '/metrics') {
        const lines = [`forgetmeknot_requests_total ${count.requests}`, `forgetmeknot_errors_total ${count.errors}`, `forgetmeknot_denied_total ${count.denied}`, ...Object.entries(count.byRoute).map(([k, v]) => `forgetmeknot_route_seconds_sum{route="${k}"} ${v.s.toFixed(4)}\nforgetmeknot_route_seconds_count{route="${k}"} ${v.n}`)];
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
      let route = null, groups = null;
      for (const r of ROUTES) { const m = r.re.exec(url.pathname); if (m && r.method === req.method) { route = r; groups = m.groups ?? {}; break; } }
      if (!route) throw fail(404, 'not found');
      if (level < LEVEL[route.access]) throw fail(403, `this needs ${route.access} access`);
      const p = {};
      for (const [k, v] of Object.entries(groups)) { try { p[k] = decodeURIComponent(v); } catch { throw fail(400, 'bad address'); } }
      if (p.bank !== undefined && !can(p.bank)) throw fail(403, 'this token does not cover that bank');
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
      const t = performance.now();
      const out = await route.run(memory, { ...p, body, url, can, cap, level });
      const c = (count.byRoute[`${route.method} ${route.path}`] ??= { s: 0, n: 0 });
      c.s += (performance.now() - t) / 1000; c.n++;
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
  const opts = { requestTimeout: 30_000, headersTimeout: 10_000, maxHeaderSize: 16 << 10 };
  const server = tls ? https.createServer({ ...opts, ...tls, minVersion: 'TLSv1.2' }, handler) : http.createServer(opts, handler);
  server.maxConnections = 200;
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => resolve(server)); });
}
