// Brings memories in from other places: a folder of notes, chat exports, other memory tools, past agent sessions.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { READABLE } from './files.js';
import { projectBank } from './project.js';
import { readTurns, saveSession } from './hooks.js';

const IGNORE = new Set(['node_modules', '.git', '.obsidian', '.trash', '.DS_Store', 'forgetmeknot']);
function* walk(root, dir = root, depth = 0) {
  if (depth > 12) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORE.has(e.name) || e.name.startsWith('.') || e.isSymbolicLink()) continue; // a link could lead anywhere
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(root, p, depth + 1); else if (e.isFile()) yield p;
  }
}

/**
 * Keeps a folder and a bank in step. New and changed files are read again, removed files are forgotten,
 * and with `pages` the bank's pages are written back into a "forgetmeknot" folder there.
 * Works with an Obsidian vault as it is: [[links]] become links between names.
 */
export async function syncFolder(memory, bank, dir, { source = 'user', pages = false, only = ['.md', '.markdown', '.txt', '.org', '.rst'] } = {}) {
  const root = fs.realpathSync(dir);
  memory.ensure(bank);
  const id = `folder:${crypto.createHash('sha256').update(root).digest('hex').slice(0, 16)}`;
  const was = memory.store.getSide(bank, id) ?? {};
  const now = {};
  const res = { added: 0, changed: 0, removed: 0, skipped: [], held: 0 };
  let n = 0;
  for (const f of walk(root)) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    const ext = path.extname(f).toLowerCase();
    if (!(only === 'all' ? READABLE : only).includes(ext)) continue;
    if (++n > 20_000) throw new Error('more than 20,000 files. Pick a smaller folder.');
    const st = fs.statSync(f);
    if (st.size > 50 << 20) { res.skipped.push({ file: rel, why: 'over 50 MB' }); continue; }
    const hash = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 24);
    now[rel] = hash;
    if (was[rel] === hash) continue;
    try { const r = await memory.addFile(bank, f, { source, title: rel, tags: ['folder'] }); res.held += r.quarantined; was[rel] ? res.changed++ : res.added++; } catch (e) { if (e.status === 403) throw e; delete now[rel]; res.skipped.push({ file: rel, why: e.message }); }
  }
  for (const rel of Object.keys(was)) if (!(rel in now) && !res.skipped.some((s) => s.file === rel)) { memory.forget(bank, { document: rel, quiet: true }); res.removed++; }
  memory.store.setSide(bank, id, now);
  if (pages) res.pages = (await memory.exportPages(bank, path.join(root, 'forgetmeknot'))).length;
  return res;
}
export function watchFolder(memory, bank, dir, opts, onsync) {
  let t, busy = false, again = false;
  const run = async () => { if (busy) { again = true; return; } busy = true; try { onsync(await syncFolder(memory, bank, dir, opts)); } catch (e) { onsync({ error: e.message }); } busy = false; if (again) { again = false; run(); } };
  run();
  return fs.watch(dir, { recursive: true }, (_, f) => { if (String(f).startsWith('forgetmeknot')) return; clearTimeout(t); t = setTimeout(run, 800); });
}

const when = (v) => { const t = typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : Date.parse(v); return Number.isFinite(t) ? t : undefined; };
/** Works out what a file is and turns it into { chats: [{ id, title, turns }], notes: [{ text, at }] }. */
export function readOther(text) {
  let d;
  try { d = JSON.parse(text); } catch { d = text.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); if (!d.length) throw new Error('this file is not JSON or JSON lines'); }
  const list = Array.isArray(d) ? d : d.conversations ?? d.memories ?? d.results ?? d.items ?? d.data ?? d.facts ?? d.records ?? [];
  if (!Array.isArray(list)) throw new Error('no list of chats or memories was found in this file');
  const out = { chats: [], notes: [] };
  for (const x of list) {
    if (x?.mapping && typeof x.mapping === 'object') { // ChatGPT export: walk back from the last message
      const turns = [];
      let k = x.current_node ?? Object.keys(x.mapping).at(-1);
      for (let i = 0; k && i < 20_000; i++) { const n = x.mapping[k]; const m = n?.message; const t = m?.content?.parts?.filter((p) => typeof p === 'string').join('\n'); if (t?.trim() && ['user', 'assistant', 'tool'].includes(m.author?.role)) turns.push({ role: m.author.role, content: t, at: when(m.create_time), key: m.id }); k = n?.parent; }
      out.chats.push({ id: String(x.conversation_id ?? x.id ?? out.chats.length), title: x.title, turns: turns.reverse() });
    } else if (Array.isArray(x?.chat_messages)) { // Claude export
      out.chats.push({ id: String(x.uuid ?? out.chats.length), title: x.name, turns: x.chat_messages.map((m) => ({ role: m.sender === 'human' ? 'user' : 'assistant', content: m.text || (m.content ?? []).map((c) => c.text ?? '').join('\n'), at: when(m.created_at), key: m.uuid })) });
    } else if (Array.isArray(x?.messages)) {
      out.chats.push({ id: String(x.id ?? x.session_id ?? out.chats.length), title: x.title, turns: x.messages.map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content : (m.content ?? []).map?.((c) => c.text ?? '').join('\n') ?? '', at: when(m.created_at ?? m.timestamp) })).filter((t) => ['user', 'assistant', 'tool'].includes(t.role)) });
    } else {
      const t = typeof x === 'string' ? x : x?.memory ?? x?.text ?? x?.content ?? x?.fact ?? x?.observation ?? x?.narrative;
      if (typeof t === 'string' && t.trim()) out.notes.push({ text: t, at: when(x?.occurred_start ?? x?.valid_at ?? x?.created_at ?? x?.timestamp ?? x?.date), tags: Array.isArray(x?.tags) ? x.tags.map(String) : [] });
    }
  }
  if (!out.chats.length && !out.notes.length) throw new Error('nothing to bring in was found. It reads ChatGPT and Claude exports, and lists with a "text", "memory" or "content" field.');
  return out;
}
/** What others exported is trusted like project files unless you vouch for it. */
export async function bringIn(memory, bank, text, { trusted = false } = {}) {
  const got = readOther(text);
  memory.ensure(bank);
  const res = { chats: 0, memories: 0, held: 0 };
  for (const c of got.chats) {
    const turns = c.turns.filter((t) => t.content?.trim());
    if (!turns.length) continue;
    const id = c.id.replace(/[^\w-]/g, '').slice(0, 64) || 'chat';
    memory.addTurns(bank, id, turns, { title: c.title });
    const r = await saveSession(memory, bank, { user: turns.filter((t) => t.role === 'user' && t.content.length <= 2000).map((t) => t.content), agent: turns.filter((t) => t.role === 'assistant').map((t) => t.content), repo: [] }, id, { at: turns[0].at, cap: trusted ? null : 'repo' });
    res.chats++; res.memories += r.stored; res.held += r.held;
  }
  for (const n of got.notes) { const r = await memory.retain(bank, { content: n.text, timestamp: n.at, tags: ['brought in', ...n.tags].slice(0, 20), source: trusted ? 'user' : 'repo', extract: false }); res.memories += r.stored; res.held += r.quarantined; }
  return res;
}

/** Reads past sessions of coding agents from this machine and files each one under its own project. */
export async function bringSessions(memory, { home = os.homedir(), project, max = 200 } = {}) {
  const root = path.join(home, '.claude', 'projects');
  const res = { sessions: 0, memories: 0, banks: new Set() };
  if (!fs.existsSync(root)) return { ...res, banks: [] };
  const files = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => fs.readdirSync(path.join(root, d.name)).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(root, d.name, f)));
  for (const f of files.map((p) => [fs.statSync(p).mtimeMs, p]).sort((a, b) => b[0] - a[0]).slice(0, max).map((x) => x[1])) {
    const t = readTurns(f);
    if (!t?.turns.length || !t.cwd || !fs.existsSync(t.cwd)) continue;
    const bank = projectBank(t.cwd);
    if (project && bank !== project) continue;
    memory.ensure(bank, 'coding');
    const id = path.basename(f, '.jsonl');
    memory.addTurns(bank, id, t.turns);
    res.memories += (await saveSession(memory, bank, t, id, { at: t.turns[0].at })).stored;
    res.sessions++; res.banks.add(bank);
  }
  return { ...res, banks: [...res.banks] };
}
