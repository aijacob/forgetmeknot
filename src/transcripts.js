// Finds and reads the session files coding agents leave on disk, and turns each into the same plain list of events.
// Reading only: nothing here changes or deletes another program's files.
import fs from 'node:fs';
import path from 'node:path';

const parts = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p) => p && !p.thought && typeof p.text === 'string').map((p) => p.text).join('\n') : '');
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
const rows = (text) => text.split('\n').map((l) => (l.trim() ? json(l) : null)).filter((x) => x && typeof x === 'object');
const event = (type, timestamp, content, uuid, cwd) => ({ type, timestamp, uuid, cwd, message: { role: type, content } });
const say = (type, at, text, id, cwd) => event(type, at, [{ type: 'text', text }], id, cwd);
// Known readers and editors of project files keep their name. Every other tool counts as one that brings outside text in.
const LOCAL = /^(?:read_file|read_many_files|view|replace|edit|write_file|create|str_replace_editor|apply_patch|glob|grep|list_directory|search_file_content|update_plan|todo_write)$/i;
const tool = (at, name, input, id, cwd) => event('assistant', at, [{ type: 'tool_use', name: LOCAL.test(name) ? name : `mcp__${name}`, input: input && typeof input === 'object' ? { ...input, command: Array.isArray(input.command) ? input.command.join(' ') : input.command ?? input.cmd, file_path: input.file_path ?? input.absolute_path ?? input.path } : { description: String(input ?? '').slice(0, 2000) } }], id, cwd);
const result = (at, text, id, cwd) => event('user', at, [{ type: 'tool_result', content: String(text ?? '') }], id, cwd);
// Text the agent program put in the user's mouth: its own instructions, the project's rules file, the state of the machine.
const PRESET = /^\s*(?:<(?:environment_context|user_instructions|permissions|collaboration_mode|turn_aborted|session_context|skill)\b|# AGENTS\.md instructions|This is the Gemini CLI|This is the Qwen Code)/i;

const READ = {
  codex(text) {
    const all = rows(text), out = [], cwd = all.find((r) => r.type === 'session_meta')?.payload?.cwd;
    const rich = all.some((r) => r.type === 'response_item' && r.payload?.role);
    for (const [i, { type, timestamp: at, payload: p }] of all.entries()) {
      if (!p) continue;
      const role = p.role ?? (!rich && type === 'event_msg' ? { agent_message: 'assistant', user_message: 'user' }[p.type] : null);
      if (role === 'user' || role === 'assistant') { const t = parts(p.content ?? p.message); if (t.trim() && !(role === 'user' && PRESET.test(t))) out.push(say(role, at, t, `c${i}`, cwd)); } else if (p.type === 'function_call' || p.type === 'custom_tool_call') out.push(tool(at, String(p.name), json(p.arguments ?? '') ?? p.input ?? p.arguments, `c${i}`, cwd));
      else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') out.push(result(at, typeof p.output === 'string' ? json(p.output)?.output ?? p.output : parts(p.output) || p.output?.content, `c${i}`, cwd));
    }
    return out;
  },
  gemini(text, file) {
    const whole = json(text), list = [], meta = {};
    const put = (m) => { const at = list.findIndex((x) => x.id && x.id === m.id); if (at < 0) list.push(m); else list[at] = m; };
    if (whole?.messages) { Object.assign(meta, whole); list.push(...whole.messages); } else {
      for (const r of rows(text)) {
        if (r.$rewindTo) { const at = list.findIndex((x) => x.id === r.$rewindTo); if (at >= 0) list.length = at; } else if (r.$set) { if (Array.isArray(r.$set.messages)) { list.length = 0; list.push(...r.$set.messages); } } else if (r.type && r.id) put(r); else if (r.sessionId) Object.assign(meta, r);
      }
    }
    const dir = path.dirname(path.dirname(file)), mark = path.join(dir, '.project_root');
    let cwd = meta.directories?.[0];
    if (!cwd && fs.existsSync(mark)) cwd = fs.readFileSync(mark, 'utf8').trim();
    if (!cwd) { const map = json(read(path.join(dir, '..', '..', 'projects.json')) ?? '')?.projects ?? {}; cwd = Object.entries(map).find(([, id]) => id === path.basename(dir))?.[0]; }
    return list.flatMap((m, i) => {
      const id = m.id ?? `g${i}`, at = m.timestamp;
      if (m.type === 'user') { const t = parts(m.content); return t.trim() && !PRESET.test(t) ? [say('user', at, t, id, cwd)] : []; }
      if (m.type !== 'gemini' && m.type !== 'model') return [];
      const t = parts(m.content);
      return [...(t.trim() ? [say('assistant', at, t, id, cwd)] : []), ...(m.toolCalls ?? []).flatMap((c, k) => [tool(c.timestamp ?? at, String(c.name), c.args, `${id}t${k}`, cwd), result(c.timestamp ?? at, (Array.isArray(c.result) ? c.result : []).map((x) => x?.functionResponse?.response?.output ?? '').join('\n'), `${id}r${k}`, cwd)])];
    });
  },
  qwen(text) {
    const all = rows(text), cwd = all.find((r) => r.cwd)?.cwd;
    return all.flatMap((r, i) => {
      const role = { model: 'assistant', assistant: 'assistant', user: 'user' }[r.message?.role ?? r.type], id = r.uuid ?? `q${i}`, p = r.message?.parts;
      if (!role || !Array.isArray(p) || r.type === 'system') return [];
      const t = parts(p), did = p.flatMap((x, k) => (x?.functionCall ? [tool(r.timestamp, String(x.functionCall.name), x.functionCall.args, `${id}t${k}`, cwd)] : x?.functionResponse ? [result(r.timestamp, x.functionResponse.response?.output, `${id}r${k}`, cwd)] : []));
      return [...(t.trim() && !did.length && !(role === 'user' && PRESET.test(t)) ? [say(role, r.timestamp, t, id, cwd)] : t.trim() && role === 'assistant' ? [say(role, r.timestamp, t, id, cwd)] : []), ...did];
    });
  },
  copilot(text) {
    const all = rows(text), cwd = all.find((r) => r.type === 'session.start')?.data?.context?.cwd;
    return all.flatMap((r, i) => {
      const id = r.id ?? `p${i}`, d = r.data ?? {};
      if (r.agentId) return []; // a helper agent's own log
      if ((r.type === 'user.message' || r.type === 'assistant.message') && typeof d.content === 'string' && d.content.trim()) return [say(r.type.split('.')[0], r.timestamp, d.content, id, cwd)];
      if (r.type === 'tool.execution_start') return [tool(r.timestamp, String(d.toolName), d.arguments, id, cwd)];
      if (r.type === 'tool.execution_complete') return [result(r.timestamp, d.result?.content, id, cwd)];
      return [];
    });
  },
};
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

/** The lines of a session file as events. Claude's own files already have the right shape. */
export function events(text, kind, file) { return kind && READ[kind] ? READ[kind](text, file) : text.split('\n').map(json); }

// Where each agent keeps its sessions, and what the files are called.
const HOMES = [
  ['Claude', null, (h) => [path.join(h, '.claude', 'projects')], /^[^/]+\/[^/]+\.jsonl$/],
  ['Codex', 'codex', (h, e) => [path.join(e.CODEX_HOME ?? path.join(h, '.codex'), 'sessions')], /(?:^|\/)rollout-[^/]+\.jsonl$/],
  ['Gemini CLI', 'gemini', (h, e) => [path.join(e.GEMINI_CLI_HOME ?? h, '.gemini', 'tmp')], /^[^/]+\/chats\/[^/]+\.jsonl?$/],
  ['Qwen Code', 'qwen', (h) => [path.join(h, '.qwen', 'projects')], /^[^/]+\/chats\/[^/]+\.jsonl$/],
  ['Copilot CLI', 'copilot', (h, e) => [path.join(e.COPILOT_HOME ?? path.join(h, '.copilot'), 'session-state')], /^[^/]+\/events\.jsonl$/],
];
/** Every session file found, newest first: { agent, kind, file, id, at }. Links are not followed. */
export function findSessions(home, env = {}) {
  const out = [];
  for (const [agent, kind, dirs, match] of HOMES) for (const root of dirs(home, env)) {
    const walk = (dir, depth) => {
      let list;
      try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const d of list) {
        const f = path.join(dir, d.name);
        if (d.isDirectory() && depth < 4) walk(f, depth + 1);
        else if (d.isFile() && match.test(path.relative(root, f).split(path.sep).join('/'))) {
          const own = d.name === 'events.jsonl' ? path.basename(dir) : d.name.replace(/\.jsonl?$/, '');
          out.push({ agent, kind, file: f, id: kind ? `${kind}-${own}` : own, at: fs.statSync(f).mtimeMs });
        }
      }
    };
    walk(root, 0);
  }
  return out.sort((a, b) => b.at - a.at);
}
