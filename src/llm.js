// Optional model support. Without it everything still works; with it, extraction and reflection get better.
// The API key is read from the environment each time. It is never written to the config file.
import { postJson } from './net.js';

const PRESETS = {
  openai: { baseUrl: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', apiKeyEnv: 'ANTHROPIC_API_KEY' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKeyEnv: 'GEMINI_API_KEY' },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', apiKeyEnv: 'GROQ_API_KEY' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY' },
  mistral: { baseUrl: 'https://api.mistral.ai/v1', apiKeyEnv: 'MISTRAL_API_KEY' },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', apiKeyEnv: 'DEEPSEEK_API_KEY' },
  together: { baseUrl: 'https://api.together.xyz/v1', apiKeyEnv: 'TOGETHER_API_KEY' },
  xai: { baseUrl: 'https://api.x.ai/v1', apiKeyEnv: 'XAI_API_KEY' },
  ollama: { baseUrl: 'http://localhost:11434/v1' },
  lmstudio: { baseUrl: 'http://localhost:1234/v1' },
  llamacpp: { baseUrl: 'http://localhost:8080/v1' },
  custom: {},
};
export const PROVIDERS = Object.keys(PRESETS);

function settings(cfg, env) {
  if (!Object.hasOwn(PRESETS, cfg.provider)) throw new Error(`unknown provider "${cfg.provider}". Use one of: ${PROVIDERS.join(', ')}`);
  const s = { ...PRESETS[cfg.provider], ...Object.fromEntries(Object.entries(cfg).filter(([, v]) => v !== undefined)) };
  if (!s.baseUrl) throw new Error('baseUrl is required for this provider');
  if (!s.model) throw new Error('a model name is required');
  const key = s.apiKeyEnv ? env[s.apiKeyEnv] : undefined;
  if (s.apiKeyEnv && !key) throw new Error(`set ${s.apiKeyEnv} to use ${cfg.provider}`);
  return { ...s, key, base: s.baseUrl.replace(/\/+$/, '') };
}

/** Returns an async (system, user) => object function. The model is always asked for JSON. */
export function makeLlm(cfg, env = process.env) {
  if (!cfg?.provider) return null;
  if (typeof cfg.call === 'function') return cfg.call;
  const s = settings(cfg, env);
  return async (system, user) => {
    let text;
    if (cfg.provider === 'anthropic') {
      const r = await postJson(`${s.base}/messages`, { model: s.model, max_tokens: s.maxTokens ?? 4096, system, messages: [{ role: 'user', content: user }] }, { headers: { 'x-api-key': s.key, 'anthropic-version': '2023-06-01' } });
      text = r.content?.map((c) => c.text ?? '').join('');
    } else {
      const r = await postJson(`${s.base}/chat/completions`, { model: s.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], response_format: { type: 'json_object' } }, { allowLocal: true, headers: s.key ? { authorization: `Bearer ${s.key}` } : {} });
      text = r.choices?.[0]?.message?.content;
    }
    return parseJson(text);
  };
}

export function parseJson(text) {
  const t = String(text ?? '').replace(/^\s*```(?:json)?|```\s*$/g, '');
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('the model did not return JSON');
  return JSON.parse(t.slice(a, b + 1));
}

/** Returns an async (texts) => Float32Array[] function for any OpenAI-style /embeddings endpoint. */
export function makeEmbedder(cfg, env = process.env) {
  if (!cfg?.provider) return null;
  if (typeof cfg.call === 'function') return cfg.call;
  const s = settings(cfg, env);
  return async (texts) => {
    const out = [];
    for (let i = 0; i < texts.length; i += 64) {
      const r = await postJson(`${s.base}/embeddings`, { model: s.model, input: texts.slice(i, i + 64) }, { allowLocal: true, headers: s.key ? { authorization: `Bearer ${s.key}` } : {} });
      for (const d of [...r.data].sort((x, y) => x.index - y.index)) out.push(unit(d.embedding));
    }
    return out;
  };
}
export function unit(v) {
  const f = Float32Array.from(v);
  let n = 0;
  for (const x of f) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < f.length; i++) f[i] /= n;
  return f;
}
