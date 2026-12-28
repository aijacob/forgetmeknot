// Outgoing requests. Nothing here runs unless you configure a model, an embedder or a webhook.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) blocked.addSubnet(a, p, 'ipv6');

export function isPrivate(ip) {
  const v = net.isIP(ip);
  if (!v) return true;
  const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip) || (v === 6 && /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip));
  if (mapped) {
    if (!mapped[2]) return isPrivate(mapped[1]);
    const n = (parseInt(mapped[1], 16) << 16 | parseInt(mapped[2], 16)) >>> 0;
    return isPrivate([n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255].join('.'));
  }
  return blocked.check(ip, v === 6 ? 'ipv6' : 'ipv4');
}
const loopback = (h) => /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i.test(h);

/**
 * Requests with a size cap and a timeout.
 * allowLocal: true lets a model on this machine be used over plain http (Ollama, LM Studio).
 * Everything else must be https, and private addresses are refused at connect time, after DNS.
 */
export function postJson(url, body, { headers = {}, allowLocal = false, timeout = 60_000, maxBytes = 20 << 20 } = {}) {
  return call(url, { method: 'POST', body: Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)), headers: { 'content-type': 'application/json', ...headers }, allowLocal, timeout, maxBytes })
    .then(({ data }) => { const text = data.toString(); try { return text ? JSON.parse(text) : null; } catch { return text; } });
}
/** Fetches a public page. Follows up to five redirects and checks every stop again. */
export async function getPage(url, hops = 5) {
  const r = await call(url, { method: 'GET', headers: { accept: 'text/html,text/plain,text/markdown,application/pdf;q=0.9' }, timeout: 30_000, maxBytes: 30 << 20, follow: true });
  if (r.to) { if (!hops) throw new Error('too many redirects'); return getPage(new URL(r.to, url).href, hops - 1); }
  return { ...r, url };
}
/** Passes a request on and hands back the live response, for the proxy. */
export function relay(url, { headers, body, allowLocal }) { return call(url, { method: 'POST', body, headers, allowLocal, timeout: 600_000, live: true }); }

function call(url, { method, body: data, headers = {}, allowLocal = false, timeout, maxBytes, follow, live }) {
  const u = new URL(url);
  const local = loopback(u.hostname);
  if (local && !allowLocal) return Promise.reject(new Error(`refusing to call a local address: ${u.hostname}`));
  if (!local && u.protocol !== 'https:') return Promise.reject(new Error('only https addresses are allowed'));
  if (!/^https?:$/.test(u.protocol)) return Promise.reject(new Error('only http and https are supported'));
  if (u.username || u.password) return Promise.reject(new Error('put credentials in a header, not in the address'));
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!local && net.isIP(host) && isPrivate(host)) return Promise.reject(new Error(`refusing to call a private address: ${host}`));
  const lookup = (name, opts, cb) => dns.lookup(name, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err);
    if (!local && list.some((a) => isPrivate(a.address))) return cb(new Error(`refusing to call a private address behind ${name}`));
    return opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  });
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).request(u, { method, lookup, headers: { ...(data ? { 'content-length': data.length } : {}), 'user-agent': 'forgetmeknot', ...headers } }, (res) => {
      if (live) return resolve(res);
      if (follow && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return resolve({ to: res.headers.location }); }
      const parts = [];
      let size = 0;
      res.on('data', (d) => { size += d.length; size > maxBytes ? req.destroy(new Error('the reply was too large')) : parts.push(d); });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode >= 300) return reject(Object.assign(new Error(`${u.hostname} answered ${res.statusCode}`), { status: res.statusCode }));
        resolve({ data: Buffer.concat(parts), type: String(res.headers['content-type'] ?? '') });
      });
    });
    req.setTimeout(timeout, () => req.destroy(new Error(`${u.hostname} did not answer in time`)));
    req.on('error', reject);
    req.end(data);
  });
}
