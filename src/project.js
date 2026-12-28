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
export function commits(root, max = 300) {
  const out = execFileSync('git', [...SAFE, 'log', `--max-count=${Math.min(Math.max(1, +max || 300), 5000)}`, '--no-merges', '--no-show-signature', '--no-color', '--format=%H%x1f%cI%x1f%s%x1f%b%x1e'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' },
  });
  return out.split('\x1e').map((r) => r.trim().split('\x1f')).filter((r) => r.length >= 3)
    .map(([hash, date, subject, body = '']) => ({ hash, date, text: `${subject}\n${body.replace(/^(?:Signed-off-by|Co-authored-by|Change-Id|Reviewed-by):.*$/gim, '')}`.trim() }));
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

export async function learn(memory, bank, root, { max, git = true, docs = true } = {}) {
  const res = { commits: 0, documents: 0, quarantined: 0 };
  memory.ensure(bank, 'coding');
  if (docs) for (const d of projectDocs(root)) { const r = await memory.addKnowledge(bank, { ...d, source: 'repo' }); res.documents++; res.quarantined += r.quarantined; }
  if (git) {
    const have = new Set([...memory.need(bank).records.values()].map((r) => r.doc));
    for (const c of commits(root, max)) {
      const id = `commit ${c.hash.slice(0, 12)}`;
      if (have.has(id) || c.text.length < 12) continue;
      const r = await memory.retain(bank, { content: c.text.slice(0, 4000), source: 'repo', documentId: id, timestamp: c.date, context: id, tags: ['git'], extract: false, automatic: true });
      if (r.stored) res.commits++;
      res.quarantined += r.quarantined;
    }
  }
  return res;
}
