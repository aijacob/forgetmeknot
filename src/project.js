// Works out which bank belongs to the current project, and reads a repo without trusting it.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sha256 } from './crypto.js';

// A repo cannot choose its bank: there is no per-repo setting, and the folder path decides the name.
// Going by the git remote would let any clone that claims the same address read your notes.
export function projectRoot(cwd = process.cwd()) {
  let dir = fs.realpathSync(cwd);
  for (;;) {
    const g = path.join(dir, '.git');
    const st = fs.lstatSync(g, { throwIfNoEntry: false });
    if (st?.isDirectory()) return dir;
    if (st?.isFile()) {
      // A linked worktree shares its main repo's bank, but only if that repo lists the worktree as its own.
      try {
        const link = path.resolve(dir, /^gitdir: (.+)$/m.exec(fs.readFileSync(g, 'utf8'))[1].trim());
        const back = fs.realpathSync(fs.readFileSync(path.join(link, 'gitdir'), 'utf8').trim());
        if (back === fs.realpathSync(g) && path.basename(path.dirname(link)) === 'worktrees') return fs.realpathSync(path.resolve(link, '..', '..', '..'));
      } catch { /* a submodule or a fake link: treat this folder as its own project */ }
      return dir;
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
export function projectBank(cwd) {
  const root = projectRoot(cwd);
  if (!root) return 'default';
  const base = path.basename(root).normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 60) || 'project';
  return `${base}-${sha256(root).slice(0, 8)}`;
}

// Settings inside a cloned repo can make git run programs. These flags switch those off.
const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', '-c', 'core.sshCommand=false', '-c', 'protocol.allow=never', '--no-pager'];
const git = (root, args, { timeout = 60_000 } = {}) => execFileSync('git', [...SAFE, ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, timeout, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' } });
export function commits(root, max = 300) {
  try { git(root, ['rev-parse', '--verify', '-q', 'HEAD']); } catch { return []; } // a new project without a first commit
  const out = git(root, ['log', `--max-count=${Math.min(Math.max(1, +max || 300), 5000)}`, '--no-merges', '--no-show-signature', '--no-color', '--name-only', '--format=%x1e%H%x1f%cI%x1f%s%x1f%b%x1f']);
  return out.split('\x1e').map((r) => r.trim().split('\x1f')).filter((r) => r.length >= 3)
    .map(([hash, date, subject, body = '', files = '']) => ({ hash, date, files: files.split('\n').map((f) => f.trim()).filter(Boolean), text: `${subject}\n${body.replace(/^(?:Signed-off-by|Co-authored-by|Change-Id|Reviewed-by):.*$/gim, '')}`.trim() }));
}

const FILE = /(?<![\w@/.-])(?:\.\/)?((?:[\w@.-]+\/)*[\w@-][\w@.-]*\.[A-Za-z][A-Za-z0-9]{0,6})(?![\w/])/g;
/**
 * Has the code moved on since these notes were written? Returns id -> { changed: [...], gone: [...] } for the files a note names.
 * Only names that stand in the note itself are given back, so a file name chosen by the repo cannot smuggle text in.
 */
export function moved(root, memories) {
  const out = new Map(), want = new Map();
  try {
    let oldest = Infinity;
    for (const m of memories.slice(0, 40)) {
      const names = [...new Set([...m.text.matchAll(FILE)].map((x) => x[1]).filter((f) => f.length < 160 && /[A-Za-z]/.test(f)))].slice(0, 6);
      const at = Date.parse(m.at ?? m.date);
      if (names.length && Number.isFinite(at)) { want.set(m.id, { names, at }); oldest = Math.min(oldest, at); }
    }
    if (!want.size) return out;
    const quick = { timeout: 1500 };
    const files = git(root, ['ls-files', '-z'], quick).split('\0').filter(Boolean), by = new Map();
    for (const f of files) { const b = f.split('/').at(-1); by.set(b, by.has(b) ? null : f); }
    const all = new Set(files), find = (n) => (all.has(n) ? n : n.includes('/') ? files.filter((f) => f.endsWith(`/${n}`)).slice(0, 2) : by.get(n));
    const last = new Map(), dropped = new Set();
    let when = 0;
    for (const l of git(root, ['log', '--max-count=2000', `--since=${new Date(oldest).toISOString()}`, '--no-show-signature', '--no-color', '--name-status', '--format=%x1e%ct'], quick).split('\n')) {
      if (l[0] === '\x1e') { when = +l.slice(1) * 1000; continue; }
      const [how, a, b] = l.split('\t');
      if (!a) continue;
      for (const f of b ? [a, b] : [a]) (last.get(f) ?? last.set(f, []).get(f)).push(when);
      if (how === 'D' || how[0] === 'R') dropped.add(a);
    }
    for (const [id, { names, at }] of want) {
      const changed = [], gone = [];
      for (const n of names) {
        const hit = find(n), f = Array.isArray(hit) ? (hit.length === 1 ? hit[0] : null) : hit;
        if (f) { if ((last.get(f) ?? []).some((t) => t > at + 6e4)) changed.push(n); } else if (hit === undefined || (Array.isArray(hit) && !hit.length)) { if ([...dropped].some((d) => d === n || d.endsWith(`/${n}`))) gone.push(n); }
      }
      if (changed.length || gone.length) out.set(id, { ...(changed.length ? { changed } : {}), ...(gone.length ? { gone } : {}) });
    }
  } catch { /* no git here, or it took too long: say nothing */ }
  return out;
}

// ---- a map of the code, worked out by reading it. Nothing in the project is run. ----
const LANG = { js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript', py: 'Python', go: 'Go', rs: 'Rust', rb: 'Ruby', java: 'Java', kt: 'Kotlin', swift: 'Swift', php: 'PHP', cs: 'C#', cpp: 'C++', c: 'C', dart: 'Dart', vue: 'Vue', svelte: 'Svelte', sql: 'SQL', css: 'CSS', scss: 'CSS', html: 'HTML' };
const SKIP = /(?:^|\/)(?:node_modules|vendor|dist|build|out|\.next|\.git|coverage|target|__pycache__|\.venv|venv)(?:\/|$)/;
export function survey(root) {
  const files = git(root, ['ls-files', '-z']).split('\0').filter((f) => f && !SKIP.test(f)).slice(0, 20_000);
  const read = (f, max = 200_000) => { const p = path.join(root, f); const st = fs.lstatSync(p, { throwIfNoEntry: false }); return st?.isFile() && st.size <= max && fs.realpathSync(p).startsWith(root + path.sep) ? fs.readFileSync(p, 'utf8') : ''; };
  const json = (f) => { try { return JSON.parse(read(f)); } catch { return null; } };
  const langs = {}, dirs = {}, imported = {};
  for (const f of files) {
    const l = LANG[path.extname(f).slice(1)];
    if (l) langs[l] = (langs[l] ?? 0) + 1;
    const d = f.includes('/') ? f.split('/').slice(0, 2).filter((x, i, a) => i < a.length - 1 || !x.includes('.')).join('/') : '';
    if (d) (dirs[d] ??= []).push(f);
  }
  const code = files.filter((f) => /\.(?:[mc]?[jt]sx?|py|go|rb|rs|php)$/.test(f)).slice(0, 1500);
  const what = {};
  for (const f of code) {
    const t = read(f, 100_000);
    const names = [...t.matchAll(/^(?:export (?:default )?(?:async )?(?:function|class|const|interface|type) (\w+)|(?:def|class) (\w+)|func (?:\([^)]*\) )?([A-Z]\w*)|pub (?:fn|struct|enum) (\w+))/gm)].map((m) => m[1] || m[2] || m[3] || m[4]).filter((n) => !n.startsWith('_')).slice(0, 8);
    if (names.length) what[f] = names;
    for (const m of t.matchAll(/(?:from|require\(|import)\s*\(?['"](\.{1,2}\/[^'"]+)['"]/g)) { const base = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1])); const hit = [base, ...['.js', '.ts', '.tsx', '.jsx', '.mjs', '/index.js', '/index.ts', '/index.tsx'].map((x) => base + x)].find((x) => code.includes(x)); if (hit) imported[hit] = (imported[hit] ?? 0) + 1; }
  }
  const out = ['# Shape of the project', `${files.length} files. Languages: ${Object.entries(langs).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([l, n]) => `${l} (${n})`).join(', ') || 'none found'}.`];
  const pkg = json('package.json');
  if (pkg) {
    if (pkg.description) out.push(`The package ${pkg.name ?? ''} is described as: ${pkg.description}`);
    const s = Object.entries(pkg.scripts ?? {}).slice(0, 15).map(([k, v]) => `"npm run ${k}" runs ${v}`);
    if (s.length) out.push('# Commands', ...s.map((x) => `- ${x}`));
    const d = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }); if (d.length) out.push('# Dependencies', `The project uses ${d.slice(0, 40).join(', ')}.`);
  }
  for (const [f, re, l] of [['pyproject.toml', /^\s*"?([\w-]+)"?\s*(?:[><=~]=?|=)/gm, 'Python'], ['requirements.txt', /^([\w-]+)/gm, 'Python'], ['go.mod', /^\s+([\w./-]+) v/gm, 'Go'], ['Cargo.toml', /^([\w-]+)\s*=\s*(?:"|\{)/gm, 'Rust']]) { const t = read(f); const d = [...t.matchAll(re)].map((m) => m[1]).slice(0, 40); if (d.length) out.push(`# ${l} setup in ${f}`, `Names listed there: ${[...new Set(d)].join(', ')}.`); }
  const big = Object.entries(dirs).sort((a, b) => b[1].length - a[1].length).slice(0, 14);
  if (big.length) out.push('# Folders', ...big.map(([d, l]) => `- ${d} holds ${l.length} files, such as ${l.slice(0, 4).map((f) => path.posix.basename(f)).join(', ')}`));
  const hubs = Object.entries(imported).sort((a, b) => b[1] - a[1]).slice(0, 12);
  if (hubs.length) out.push('# Files the rest leans on', ...hubs.map(([f, n]) => `- ${f} is imported by ${n} files${what[f] ? ` and defines ${what[f].join(', ')}` : ''}`));
  const main = Object.entries(what).filter(([f]) => !imported[f] || imported[f] < 3).slice(0, 40);
  if (main.length) out.push('# What is defined where', ...main.map(([f, n]) => `- ${f} defines ${n.join(', ')}`));
  return out.join('\n');
}

const DOCS = ['README.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md', 'AGENTS.md', 'docs/README.md', 'docs/architecture.md'];
export function projectDocs(root) {
  const out = [];
  for (const d of DOCS) {
    const f = path.join(root, d);
    const st = fs.lstatSync(f, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size > 500_000) continue; // a symlink could point at a private file
    if (!fs.realpathSync(f).startsWith(root + path.sep)) continue;
    out.push({ title: d, text: fs.readFileSync(f, 'utf8') });
  }
  return out;
}

export async function learn(memory, bank, root, { max, git = true, docs = true, map = true } = {}) {
  const res = { commits: 0, documents: 0, quarantined: 0, map: false };
  memory.ensure(bank, 'coding');
  if (memory.need(bank).bank.root !== root) memory.updateBank(bank, { root });
  if (map) { try { const r = await memory.addKnowledge(bank, { title: 'Map of the code', text: survey(root), source: 'repo' }); res.map = true; res.quarantined += r.quarantined; } catch { /* no git, or nothing to map */ } }
  if (docs) for (const d of projectDocs(root)) { const r = await memory.addKnowledge(bank, { ...d, source: 'repo' }); res.documents++; res.quarantined += r.quarantined; }
  if (git) {
    const have = new Set([...memory.need(bank).records.values()].map((r) => r.doc));
    for (const c of commits(root, max)) {
      const id = `commit ${c.hash.slice(0, 12)}`;
      if (have.has(id) || c.text.length < 12) continue;
      const r = await memory.retain(bank, { content: c.text.slice(0, 4000), source: 'repo', documentId: id, timestamp: c.date, context: id, names: c.files.slice(0, 12), tags: ['git'], extract: false, automatic: true });
      if (r.stored) res.commits++;
      res.quarantined += r.quarantined;
    }
  }
  return res;
}
