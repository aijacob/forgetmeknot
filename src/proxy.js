// Memory for any app that lets you change its API address. Point the app at
//   http://127.0.0.1:7433/proxy/<bank>/v1   with a forgetmeknot token as its key.
// Your real provider key stays in this process and the app never sees it.
import { envelope } from './engine.js';
import { settings } from './llm.js';
import { relay } from './net.js';
import { textOf } from './wrap.js';

const DROP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding', 'set-cookie', 'alt-svc', 'strict-transport-security']);

/** Pulls the reply text out of a stream of server-sent events, for both common formats. */
export function streamReader() {
  let rest = '', text = '';
  return {
    push(chunk) {
      rest += chunk;
      let i;
      while ((i = rest.indexOf('\n')) >= 0) {
        const line = rest.slice(0, i).trim(); rest = rest.slice(i + 1);
        if (!line.startsWith('data:') || text.length > 200_000) continue;
        try { const d = JSON.parse(line.slice(5)); text += d.choices?.[0]?.delta?.content ?? (d.type === 'content_block_delta' ? d.delta?.text ?? '' : '') ?? ''; } catch { /* [DONE] and half lines */ }
      }
      if (rest.length > 1 << 20) rest = '';
    },
    text: () => text,
  };
}

export async function proxy(memory, bank, kind, body, res, { source, save, headers, env = process.env }) {
  const cfg = memory.store.config.proxy;
  if (!cfg) throw Object.assign(new Error('the proxy is off. Turn it on with: knot proxy <provider>'), { status: 409 });
  if ((cfg.provider === 'anthropic') !== (kind === 'messages')) throw Object.assign(new Error(`the proxy is set to ${cfg.provider}, which does not speak this format`), { status: 409 });
  if (!Array.isArray(body.messages)) throw Object.assign(new Error('messages is required'), { status: 400 });
  const s = settings({ ...cfg, anyModel: true }, env);
  const q = textOf([...body.messages].reverse().find((m) => m.role === 'user')?.content);
  let block = '';
  if (q && memory.store.bankRow(bank)) { const r = await memory.recall(bank, q, { maxTokens: 1000, minTrust: 'agent' }); if (r.memories.length) block = envelope(r.memories); }
  const next = { ...body, ...(cfg.model ? { model: cfg.model } : {}) };
  if (block) {
    if (kind === 'messages') next.system = Array.isArray(body.system) ? [...body.system, { type: 'text', text: block }] : [body.system, block].filter(Boolean).join('\n\n');
    else { const at = body.messages.findLastIndex((m) => m.role === 'system' || m.role === 'developer') + 1; next.messages = [...body.messages.slice(0, at), { role: 'system', content: block }, ...body.messages.slice(at)]; }
  }
  const up = await relay(`${s.base}/${kind === 'messages' ? 'messages' : 'chat/completions'}`, {
    allowLocal: true, body: Buffer.from(JSON.stringify(next)),
    headers: { 'content-type': 'application/json', accept: headers.accept ?? '*/*', ...(kind === 'messages' ? { 'x-api-key': s.key, 'anthropic-version': headers['anthropic-version'] ?? '2023-06-01', ...(headers['anthropic-beta'] ? { 'anthropic-beta': headers['anthropic-beta'] } : {}) } : s.key ? { authorization: `Bearer ${s.key}` } : {}) },
  });
  const h = {};
  for (const [k, v] of Object.entries(up.headers)) if (!DROP.has(k)) h[k] = v;
  res.writeHead(up.statusCode, { ...h, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-memories-used': block ? 'yes' : 'no' });
  const live = /event-stream/.test(up.headers['content-type'] ?? '');
  const reader = streamReader();
  const parts = [];
  let size = 0;
  res.on('close', () => up.destroy());
  for await (const c of up) { if (!res.write(c)) await new Promise((r) => { res.once('drain', r); res.once('close', r); }); if (live) reader.push(c.toString()); else if ((size += c.length) < 8 << 20) parts.push(c); }
  res.end();
  if (!save || up.statusCode !== 200 || memory.offRecord(bank).on) return;
  let answer = reader.text();
  if (!live) { try { const d = JSON.parse(Buffer.concat(parts)); answer = textOf(kind === 'messages' ? d.content : d.choices?.[0]?.message?.content); } catch { /* not JSON */ } }
  if (q) await memory.retain(bank, { content: q, source, context: 'conversation', automatic: true });
  if (answer) await memory.retain(bank, { content: answer, source: 'agent', context: 'conversation', automatic: true });
}
