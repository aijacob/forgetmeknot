// Two-line memory for an existing model client. Recalls before each call, retains after it.
import { envelope } from './engine.js';

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p) => p.type === 'text').map((p) => p.text).join('\n') : '');

async function before(memory, bank, messages, opts) {
  const last = [...messages].reverse().find((m) => m.role === 'user');
  const q = textOf(last?.content);
  if (!q) return { q, block: '' };
  try {
    const r = await memory.recall(bank, q, { maxTokens: opts.maxTokens ?? 1000, minTrust: opts.minTrust ?? 'agent' });
    return { q, block: r.memories.length ? envelope(r.memories) : '' };
  } catch (e) { if (e.status === 404) return { q, block: '' }; throw e; }
}
async function after(memory, bank, q, answer, opts) {
  if (opts.retain === false) return;
  if (q) await memory.retain(bank, { content: q, source: 'user', context: 'conversation' });
  if (answer) await memory.retain(bank, { content: answer, source: 'agent', context: 'conversation' });
}
// Only the one method is replaced; everything else on the client works as before.
const patch = (obj, key, value) => new Proxy(obj, { get: (t, p) => { if (p === key) return value; const v = Reflect.get(t, p, t); return typeof v === 'function' ? v.bind(t) : v; } });

export function wrapOpenAI(client, { memory, bank, ...opts }) {
  const create = async (body, ...rest) => {
    const { q, block } = await before(memory, bank, body.messages, opts);
    const r = await client.chat.completions.create(block ? { ...body, messages: [{ role: 'system', content: block }, ...body.messages] } : body, ...rest);
    await after(memory, bank, q, body.stream ? '' : textOf(r.choices?.[0]?.message?.content), opts);
    return r;
  };
  return patch(client, 'chat', patch(client.chat, 'completions', patch(client.chat.completions, 'create', create)));
}

export function wrapAnthropic(client, { memory, bank, ...opts }) {
  const create = async (body, ...rest) => {
    const { q, block } = await before(memory, bank, body.messages, opts);
    const system = !block ? body.system : Array.isArray(body.system) ? [...body.system, { type: 'text', text: block }] : [body.system, block].filter(Boolean).join('\n\n');
    const r = await client.messages.create(block ? { ...body, system } : body, ...rest);
    await after(memory, bank, q, body.stream ? '' : textOf(r.content), opts);
    return r;
  };
  return patch(client, 'messages', patch(client.messages, 'create', create));
}
