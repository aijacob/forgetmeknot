#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const HELP = `forgetmeknot: encrypted, local memory for AI agents

Start
  init                          set up memory for this project and learn from its docs, code and git history
  install <agent>|all|list      connect a coding agent (25 are known). --print shows the settings instead
  rules                         add a short note about memory to AGENTS.md
  app [--port 7433]             open the app and HTTP API, on this machine only

Use
  remember <text>               save something (or pipe text in with -)
  recall <question>             search. --as-of <date> looks back in time
  reflect <question>            answer from several memories, or list the evidence
  why <file>                    what is known about a file
  about <name> | names | map    people, tools and things, and how they connect
  profile | list | show <id> | timeline | tags | stats

Bring things in
  add <file|folder|url>...      PDF, Word, Excel, PowerPoint, EPUB, web pages, text, code. Images and sound with a model
  sync <folder> [--watch] [--pages]   keep a notes folder or Obsidian vault in step
  bring <file>                  an export from ChatGPT, Claude or another memory tool
  bring hindsight <url> <bank>  everything from a Hindsight server      bring claude-mem
  bring sessions                past sessions of Claude, Codex, Gemini, Qwen and Copilot
  learn [--max 300]             read project docs, code and git history again
  docs | docs show <id> | docs tag <id> --tag <t> | docs delete <id>

Look after it
  tasks | task add <text> | task done <id>   work that outlives a session
  recap [--days 7]              what was decided, fixed and changed lately
  retire <id> [--reason] | restore <id> | retired   set aside without deleting
  review                        what is held back, disputed, fading or out of date
  edit <id> <text> | pin <id> | unpin <id> | confirm <id> | accept <id>
  join <name> <other>...        treat several spellings as one name
  forget <id>...                delete for good. Also --document --entity --tag --before --all
  quarantine | quarantine release <id>...

Pages and conversations
  pages | page <name> | page set <name> --question <q> [--trigger read|hourly|daily|manual]
  page move <name> --name <new> | page history <name> | page delete <name> | page export <folder> [--names] | refresh
  sessions | session <id> | session search <words> | session delete <id>

Banks and sharing
  banks | bank | bank create <name> [--template coding|personal|support] | bank set | bank clone <new> | bank rename <new> | bank delete
  export <file> | import <file>    encrypted with a passphrase you type
  backup <file> | restore-backup <file>   every bank in one encrypted file
  share <file>                  two-way sync through one encrypted file in a shared folder

Connections (all optional)
  model <provider> <name> [--sees]   a model for extraction and answers     model off
  embedder <provider> <name>    replace the built-in search by meaning      embedder off
  hears <provider> <name>       a speech model for sound and video          hears off
  proxy <provider> [model]      give any OpenAI or Anthropic app memory     proxy off
  webhook <url> [--secret-env]  webhook off
  mcp [--read-only] [--tools all|a,b] [--also <bank>]   run the MCP server over stdio
  token create|list|revoke      access tokens for the HTTP API
  pause [--hours 2] [--all]     off the record: nothing is saved        resume
  audit | verify | doctor

Common options: --bank <name> (default: this project)  --json  --tag  --source user|agent|repo|external`;

const opt = (type, multiple) => ({ type, ...(multiple ? { multiple } : {}) });
const { values: o, positionals: [cmd, ...args] } = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: {
      bank: opt('string'), json: opt('boolean'), help: opt('boolean'), version: opt('boolean'), tag: opt('string', true), source: opt('string'), context: opt('string'), at: opt('string'), document: opt('string'), entity: opt('string'), before: opt('string'), since: opt('string'), until: opt('string'),
      hours: opt('string'), all: opt('boolean'), yes: opt('boolean'), external: opt('boolean'), trace: opt('boolean'), 'max-tokens': opt('string'), type: opt('string'), max: opt('string'), template: opt('string'), mission: opt('string'), directive: opt('string', true), skepticism: opt('string'), literalism: opt('string'), empathy: opt('string'), 'keep-days': opt('string'), off: opt('string', true), block: opt('boolean'), redact: opt('boolean'),
      question: opt('string'), text: opt('string'), refresh: opt('boolean'), plaintext: opt('boolean'), trusted: opt('boolean'), name: opt('string'), 'base-url': opt('string'), 'key-env': opt('string'), 'secret-env': opt('string'), 'read-only': opt('boolean'), port: opt('string'), host: opt('string'), 'public-host': opt('string'), 'tls-cert': opt('string'), 'tls-key': opt('string'), access: opt('string'), days: opt('string'), remove: opt('boolean'), reembed: opt('boolean'), 'no-learn': opt('boolean'), 'as-of': opt('string'), print: opt('boolean'), watch: opt('boolean'), pages: opt('boolean'), sees: opt('boolean'), trigger: opt('string'), tools: opt('string'), also: opt('string', true), memories: opt('boolean'), force: opt('boolean'), reason: opt('string'), names: opt('boolean'), 'dry-run': opt('boolean'), whole: opt('boolean'), needs: opt('string', true), note: opt('string'), weight: opt('string'), 'session-days': opt('string'),
    } });
  } catch (e) { console.error(e.message); process.exit(2); }
})();

if (o.version) { console.log(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version); process.exit(0); }
if (!cmd || o.help || cmd === 'help') { console.log(HELP); process.exit(0); }

const { Forgetmeknot } = await import('./engine.js');
const { projectBank, projectRoot, learn } = await import('./project.js');

// A person at a terminal may speak as the user. A script, a pipe or an agent's shell may not.
const person = Boolean(process.stdin.isTTY && process.stdout.isTTY) && !['CLAUDECODE', 'CURSOR_AGENT', 'CODEX_SANDBOX', 'GEMINI_CLI', 'OPENCODE'].some((k) => process.env[k]);
const needPerson = (what) => { if (!person) throw new Error(`${what} needs a person at a terminal`); };
const out = (data, text) => console.log(o.json || text === undefined ? JSON.stringify(data, null, 2) : text);
const row = (m) => `${m.id}  ${m.date}  ${(m.source ?? '').padEnd(8)} ${m.text.replace(/\s+/g, ' ')}${m.proof > 1 ? `  (seen ${m.proof} times)` : ''}${m.outdated ? '  (outdated)' : ''}`;
const table = (rows, none) => (rows.length ? rows.map(row).join('\n') : none);

async function ask(label, hidden) {
  needPerson(label);
  const rl = (await import('node:readline')).createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) { const w = rl._writeToOutput.bind(rl); rl._writeToOutput = (s) => { if (s.includes(label)) w(label); }; }
  return new Promise((r) => rl.question(label, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); r(a); }));
}
const passphrase = async (twice) => {
  if (process.env.FORGETMEKNOT_EXPORT_PASSPHRASE) return process.env.FORGETMEKNOT_EXPORT_PASSPHRASE;
  const p = await ask('Passphrase (12 characters or more): ', true);
  if (twice && p !== await ask('Again: ', true)) throw new Error('the passphrases do not match');
  return p;
};
const confirm = async (what) => { if (o.yes) return; if (!/^y/i.test(await ask(`${what} This cannot be undone. y/N `))) throw new Error('cancelled'); };
const stdin = async () => { const c = []; for await (const d of process.stdin) c.push(d); return Buffer.concat(c).toString(); };

let m;
async function main() {
  if (cmd === 'hook') return hook();
  m = new Forgetmeknot();
  const bank = o.bank ?? process.env.FORGETMEKNOT_BANK ?? projectBank();
  const source = o.source ?? (person ? 'user' : 'agent');
  if (source === 'user' && !person) throw new Error('only a person at a terminal can save as "user"');

  switch (cmd) {
    case 'init': {
      const root = projectRoot();
      m.ensure(bank, o.template ?? 'coding');
      const r = root && !o['no-learn'] ? await learn(m, bank, root, { max: o.max }) : { commits: 0, documents: 0, quarantined: 0 };
      const { found } = await import('./install.js');
      const here = found();
      return out({ bank, ...r }, `Memory for this project is ready.\n  Bank       ${bank}\n  Learned    ${r.documents} documents, ${r.commits} commits${r.quarantined ? `\n  Held back  ${r.quarantined} passages that read like orders. See: forgetmeknot quarantine` : ''}\n  Key        ${{ file: path.join(m.store.dirs.config, 'master.key') + '  (back this up: without it the memory cannot be read)', env: 'from FORGETMEKNOT_KEY', passphrase: 'from your passphrase', command: 'from your key command' }[m.store.keySource]}\nNext: ${here.length ? `knot install all  (found ${here.join(', ')})` : 'knot install <agent>'}, then knot app`);
    }
    case 'remember': {
      const piped = args[0] === '-';
      const content = piped ? await stdin() : args.join(' ');
      const r = await m.retain(bank, { content, source: piped && !o.source ? 'external' : source, context: o.context, tags: o.tag, timestamp: o.at, documentId: o.document, type: o.type, dryRun: o['dry-run'], ...(o.whole ? { keep: 'whole' } : {}) });
      if (r.dryRun) return out(r, `Would save ${r.stored}. Nothing was written.\n${r.memories.map((x) => `  ${x.held ? 'held back' : 'keep'}  ${x.text}${x.tags.length ? `  [${x.tags.join(', ')}]` : ''}`).join('\n')}`);
      const red = Object.keys(r.redacted);
      return out(r, [`Saved ${r.stored}${r.duplicates ? `, ${r.duplicates} already known` : ''}.`, red.length && `Removed before saving: ${red.join(', ')}.`, r.quarantined && `Held back ${r.quarantined} that read like orders to an agent.`, piped && !o.source && 'Piped text is marked as outside text. Use --source to change that.'].filter(Boolean).join(' '));
    }
    case 'recall': {
      const r = await m.recall(bank, args.join(' '), { tags: o.tag, since: o.since, until: o.until, types: o.type ? [o.type] : undefined, maxTokens: o['max-tokens'], includeExternal: o.external, trace: o.trace, asOf: o['as-of'] });
      return out(r, `${table(r.memories, 'Nothing found.')}${r.hidden.external ? `\n${r.hidden.external} from outside sources left out. Add --external to see them.` : ''}`);
    }
    case 'reflect': { const r = await m.reflect(bank, args.join(' '), { tags: o.tag }); const gaps = r.missing?.length ? `\n\nMissing: ${r.missing.join(' ')}` : ''; return out(r, r.model ? `${r.answer}\n\nFrom: ${r.citations.join(', ') || 'no memory cited'}  confidence ${r.confidence}${gaps}` : `${table([...r.evidence.knowledge, ...r.evidence.observations, ...r.evidence.facts], 'Nothing found.')}${gaps}`); }
    case 'pages': { const p = m.listPages(bank); return out(p, p.map((x) => `${x.name.padEnd(24)} ${x.question ?? ''}`).join('\n') || 'No pages.'); }
    case 'page': {
      const [sub, ...rest] = args;
      if (sub === 'set') { if (o.text !== undefined) needPerson('writing a page by hand'); return out(m.setPage(bank, rest.join(' '), { question: o.question, pinned: o.text, trigger: o.trigger, tags: o.tag, maxTokens: o['max-tokens'] })); }
      if (sub === 'move') return out(m.movePage(bank, rest.join(' '), o.name));
      if (sub === 'history') { const h = m.pageHistory(bank, rest.join(' ')); return out(h, h.map((x) => `--- ${x.at}\n${x.text}`).join('\n\n') || 'No earlier versions.'); }
      if (sub === 'delete') return out({ deleted: m.deletePage(bank, rest.join(' ')) });
      if (sub === 'export') { const f = await m.exportPages(bank, rest[0] ?? 'memory-pages', { names: o.names }); return out(f, `Wrote ${f.length} files. They are not encrypted.`); }
      const p = await m.getPage(bank, args.join(' '), { refresh: o.refresh });
      return out(p, `# ${p.name}\n\n${p.text || 'Nothing yet.'}`);
    }
    case 'refresh': return out(await m.refreshPages(bank, { force: o.force ?? true }));
    case 'add': case 'docs': {
      const [sub, ...rest] = cmd === 'add' ? ['add', ...args] : args;
      if (sub === 'show') { const d = m.document(bank, rest.join(' ')); return out(d, d.passages.map((p) => `${p.text}${p.held ? '  (held back)' : ''}`).join('\n')); }
      if (sub === 'tag') return out(m.tagDocument(bank, rest.join(' '), { add: o.remove ? [] : o.tag, remove: o.remove ? o.tag : [] }));
      if (sub === 'delete') return out(m.forget(bank, { document: rest.join(' ') }));
      if (sub !== 'add') { const r = m.listKnowledge(bank); return out(r, r.map((d) => `${d.source.padEnd(8)} ${String(d.passages).padStart(4)} passages  ${d.title}`).join('\n') || 'No documents. Add one with: knot add <file>'); }
      if (!rest.length) throw new Error('say which file, folder or address to add');
      m.ensure(bank);
      const r = [];
      for (const f of rest) {
        if (/^https?:\/\//.test(f)) { r.push(await m.addPageFromWeb(bank, f, { tags: o.tag })); continue; }
        const { READABLE } = await import('./files.js');
        const dir = fs.statSync(f).isDirectory();
        const files = dir ? fs.readdirSync(f, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && READABLE.includes(path.extname(e.name).toLowerCase()) && !/node_modules|[\\/]\./.test(e.parentPath)).map((e) => path.join(e.parentPath, e.name)) : [f];
        for (const x of files) { try { r.push(await m.addFile(bank, x, { source, tags: o.tag })); } catch (e) { if (!dir) throw e; r.push({ title: x, error: e.message }); } }
      }
      return out(r, r.map((x) => (x.error ? `${x.title}: skipped, ${x.error}` : `${x.title}: ${x.passages} passages${x.quarantined ? `, ${x.quarantined} held back` : ''}`)).join('\n'));
    }
    case 'sync': {
      if (!args[0]) throw new Error('say which folder');
      const b = await import('./bring.js');
      const opts = { source, pages: o.pages, only: o.all ? 'all' : undefined };
      const say = (r) => (r.error ? `Error: ${r.error}` : `${r.added} added, ${r.changed} changed, ${r.removed} removed${r.held ? `, ${r.held} passages held back` : ''}${r.skipped.length ? `, ${r.skipped.length} skipped (${r.skipped.slice(0, 3).map((x) => `${x.file}: ${x.why}`).join('; ')})` : ''}`);
      if (o.watch) { console.log(`Watching ${args[0]}. Press Ctrl+C to stop.`); b.watchFolder(m, bank, args[0], opts, (r) => { if (r.error || r.added || r.changed || r.removed) console.log(say(r)); }); return new Promise(() => {}); }
      const r = await b.syncFolder(m, bank, args[0], opts);
      return out(r, say(r));
    }
    case 'bring': {
      const b = await import('./bring.js');
      if (args[0] === 'sessions') { const r = await b.bringSessions(m, { project: o.all ? undefined : bank, max: +(o.max ?? 200) }); return out(r, `${r.sessions} sessions read${r.sessions ? ` (${Object.entries(r.agents).map(([a, n]) => `${a} ${n}`).join(', ')})` : ''}, ${r.memories} memories kept.${o.all ? ` Banks: ${r.banks.join(', ')}` : ' Add --all for every project on this machine.'}`); }
      if (o.trusted) needPerson('vouching for a file');
      if (args[0] === 'hindsight') { const r = await b.bringHindsight(m, bank, args[1], args[2], { token: o['key-env'] ? process.env[o['key-env']] : undefined, trusted: o.trusted }); return out(r, `${r.memories} memories brought over${r.held ? `, ${r.held} held back` : ''}.`); }
      if (args[0] === 'claude-mem') { const r = await b.bringClaudeMem(m, bank, { file: args[1], project: o.name }); return out(r, `${r.memories} memories brought over from ${r.projects.join(', ') || 'no project'}.`); }
      const r = await b.bringIn(m, bank, fs.readFileSync(args[0], 'utf8'), { trusted: o.trusted });
      return out(r, `${r.chats} conversations and ${r.memories} memories brought in${r.held ? `, ${r.held} held back` : ''}.`);
    }
    case 'why': { const r = m.forFile(bank, args[0], { limit: 20, minTrust: 'repo' }); return out(r, table(r, 'Nothing is noted about this file.')); }
    case 'about': { const r = m.about(bank, args.join(' ')); return out(r, `${r.name}: ${r.type}, ${r.total} memories\n${table(r.memories, '')}`); }
    case 'map': { const g = m.graph(bank, { asOf: o['as-of'], limit: +(o.max ?? 60) }); const n = new Map(g.nodes.map((x) => [x.id, x.name])); return out(g, g.links.map((l) => { const [f, t] = l.from === l.b ? [l.b, l.a] : [l.a, l.b]; return `${n.get(f)} ${l.how ?? 'with'} ${n.get(t)}  (${l.n})`; }).join('\n') || 'Nothing is linked yet.'); }
    case 'profile': { const r = await m.profile(bank); return out(r, `Lasting\n${table(r.lasting, '  nothing yet')}\n\nRecent\n${table(r.recent, '  nothing yet')}`); }
    case 'tags': { const r = m.tags(bank, { q: args[0] }); return out(r, r.map((t) => `${String(t.count).padStart(4)}  ${t.tag}`).join('\n') || 'No tags.'); }
    case 'review': { const r = m.review(bank); return out(r, r.items.map((x) => `${x.why.padEnd(13)} ${row(x)}${x.other ? `\n${' '.repeat(14)}${x.other.source} says: ${x.other.text}  (knot accept ${x.id} | knot confirm ${x.id})` : ''}${x.files ? `\n${' '.repeat(14)}gone: ${x.files.join(', ')}` : ''}`).join('\n') || 'Nothing needs you.'); }
    case 'pause': { const r = m.pause(bank, { hours: o.hours ? +o.hours : undefined, notes: !o.all }); return out(r, `Off the record${r.until ? ` until ${r.until.slice(0, 16).replace('T', ' ')} UTC` : ''}. Nothing agents do here is saved${r.notes ? '' : ', and they are shown nothing'}. Turn it back on with: knot resume`); }
    case 'resume': needPerson('turning saving back on'); m.resume(bank); return out(m.offRecord(bank), 'Saving is back on. What happened in between stays unsaved.');
    case 'retire': return out(m.retire(bank, args, { reason: o.reason }), 'Set aside. Bring it back with: knot restore <id>');
    case 'restore': needPerson('bringing a memory back'); return out(m.restore(bank, args));
    case 'retired': { const r = m.retired(bank); return out(r, r.map((x) => `${row(x)}${x.reason ? `\n              because: ${x.reason}` : ''}`).join('\n') || 'Nothing is set aside.'); }
    case 'tasks': { const r = m.tasks(bank, { all: o.all }); return out(r, r.map((t) => `${t.id}  ${t.state.padEnd(5)} ${t.text}${t.waitsFor.length ? `  (waits for ${t.waitsFor.join(', ')})` : ''}${t.note ? `\n               ${t.note}` : ''}`).join('\n') || 'No open tasks.'); }
    case 'task': {
      const [sub, ...rest] = args;
      const s = person ? 'user' : 'agent';
      if (sub === 'add') return out(m.setTask(bank, { text: rest.join(' '), needs: o.needs, note: o.note, weight: o.weight }, { source: s }), 'Added.');
      if (['done', 'doing', 'open'].includes(sub)) return out(m.setTask(bank, { id: rest[0], state: sub, note: o.note }, { source: s }), 'Changed.');
      if (sub === 'delete') return out(m.dropTask(bank, rest[0]));
      throw new Error('use: knot task add <text> | done <id> | doing <id> | open <id> | delete <id>');
    }
    case 'recap': {
      const r = m.recap(bank, { days: +(o.days ?? 7) });
      const part = (t, l) => (l.length ? `\n${t}\n${l.map((x) => `  ${x.text ?? x}${x.was ? `\n    was: ${x.was}` : ''}`).join('\n')}\n` : '');
      return out(r, `${r.from} to ${r.to}: ${r.learned} new memories, ${r.conversations} conversations\n${part('Decided', r.decisions)}${part('Fixed or broken', r.fixes)}${part('How we work', r.rules)}${part('Changed', r.changed)}${part('Done', r.done)}${part('Notes that helped', r.helped)}${r.newNames.length ? `\nNew names: ${r.newNames.map((n) => n.name).join(', ')}` : ''}`);
    }
    case 'backup': { if (!args[0]) throw new Error('say which file to write'); const r = m.backup(args[0], await passphrase(true)); return out(r, `Wrote ${r.banks} banks and ${r.memories} records to ${r.file}, encrypted.`); }
    case 'restore-backup': { needPerson('restoring a backup'); const r = m.restoreBackup(args[0], await passphrase()); return out(r, `Restored: ${r.restored.join(', ') || 'none'}${r.skipped.length ? `. Already here, left alone: ${r.skipped.join(', ')}` : ''}`); }
    case 'edit': return out(m.edit(bank, args[0], args.slice(1).join(' '), { source }), 'Changed. The old wording is kept in its history.');
    case 'pin': case 'unpin': needPerson('pinning'); return out(m.pin(bank, args[0], cmd === 'pin'), cmd === 'pin' ? 'Pinned.' : 'Unpinned.');
    case 'confirm': needPerson('confirming'); return out(m.confirm(bank, args[0]), 'Confirmed.');
    case 'accept': needPerson('settling a disagreement'); return out(m.accept(bank, args[0]), 'Changed to the other wording.');
    case 'join': return out(m.joinNames(bank, args[0], args.slice(1)));
    case 'sessions': { const r = m.sessions(bank, { limit: +(o.max ?? 50) }); return out(r, r.map((s) => `${s.updated.slice(0, 16).replace('T', ' ')}  ${s.id.padEnd(36)}  ${String(s.turns).padStart(4)} turns  ${s.title}`).join('\n') || 'No conversations stored.'); }
    case 'session': {
      if (args[0] === 'search') { const r = m.searchSessions(bank, args.slice(1).join(' '), { limit: +(o.max ?? 20) }); return out(r, r.map((x) => `${x.date}  ${x.session}:${x.seq}  ${x.role.padEnd(9)} ${x.text.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n') || 'Nothing found.'); }
      if (args[0] === 'delete') return out(m.deleteSession(bank, args[1], { memories: o.memories }));
      const s = m.session(bank, args[0], { limit: +(o.max ?? 500) });
      return out(s, `${s.title}\n\n${s.turns.map((t) => `${t.role === 'tool' ? `[${t.name ?? 'tool'}]` : `${t.role}:`} ${t.role === 'tool' ? t.text.replace(/\s+/g, ' ').slice(0, 160) : t.text}`).join('\n\n')}`);
    }
    case 'share': {
      if (!args[0]) throw new Error('say which file, in a folder you share');
      const r = await m.share(bank, args[0], await passphrase(!fs.existsSync(args[0])));
      return out(r, `${r.in} came in, ${r.out} went out. What comes from others counts as an agent's note at most.`);
    }
    case 'rules': { const { writeRules } = await import('./install.js'); const r = writeRules(projectRoot() ?? process.cwd(), { remove: o.remove }); return out(r, r.changed ? `Updated ${r.file}.` : 'Nothing to change.'); }
    case 'learn': { const root = projectRoot(); if (!root) throw new Error('this folder is not a git project'); return out(await learn(m, bank, root, { max: o.max })); }
    case 'list': { const r = m.list(bank, { type: o.type, tag: o.tag?.[0], limit: +(o.max ?? 50), folded: !o.type }); return out(r, table(r.items, 'Nothing stored yet.')); }
    case 'show': return out(m.get(bank, args[0]));
    case 'names': { const r = m.entities(bank); return out(r, r.map((e) => `${String(e.count).padStart(4)}  ${e.name}${e.linked.length ? `  with ${e.linked.join(', ')}` : ''}`).join('\n')); }
    case 'timeline': { const r = m.timeline(bank, { limit: +(o.max ?? 100) }); return out(r, r.map((x) => `${x.date}  ${x.text}`).join('\n')); }
    case 'stats': return out(m.stats(bank));
    case 'forget': { if (o.all) await confirm(`Forget everything in "${bank}"?`); const r = m.forget(bank, { ids: args, document: o.document, entity: o.entity, tag: o.tag?.[0], before: o.before, all: o.all }); return out(r, `${r.forgotten} removed.`); }
    case 'quarantine': {
      if (args[0] === 'release') { needPerson('releasing held memories'); return out(m.release(bank, args.slice(1))); }
      const r = m.quarantine(bank);
      return out(r, r.map((x) => `${x.id}  ${x.source.padEnd(8)} ${x.text.replace(/\s+/g, ' ')}\n    held because: ${x.flags.join(', ')}`).join('\n') || 'Nothing is held back.');
    }
    case 'banks': { const r = m.listBanks().map((b) => ({ name: b.name, template: b.template, ...m.stats(b.name) })); return out(r, r.map((b) => `${b.name.padEnd(36)} ${b.facts} facts, ${b.observations} beliefs, ${b.knowledge} passages${b.quarantined ? `, ${b.quarantined} held` : ''}`).join('\n') || 'No banks yet. Run: forgetmeknot init'); }
    case 'bank': {
      const d = { mission: o.mission, directives: o.directive, retentionDays: o['keep-days'] !== undefined ? +o['keep-days'] : undefined, sessionDays: o['session-days'] !== undefined ? (o['session-days'] === 'forever' ? null : +o['session-days']) : undefined, disposition: Object.fromEntries(['skepticism', 'literalism', 'empathy'].filter((k) => o[k]).map((k) => [k, +o[k]])), defense: o.off || o.block || o.redact ? { ...(o.off ? { off: o.off.flatMap((x) => x.split(',')).filter(Boolean) } : {}), ...(o.block ? { mode: 'block' } : o.redact ? { mode: 'redact' } : {}) } : undefined };
      if (args[0] === 'create') return out(m.createBank(args[1], { template: o.template, ...d }));
      if (args[0] === 'set') { if (d.defense || d.directives) needPerson('changing defense or directives'); return out(m.updateBank(bank, d)); }
      if (args[0] === 'rename') return out(m.renameBank(bank, args[1]));
      if (args[0] === 'clone') return out(await m.cloneBank(bank, args[1]));
      if (args[0] === 'delete') { await confirm(`Delete the bank "${args[1] ?? bank}" and its key?`); return out({ deleted: m.deleteBank(args[1] ?? bank) }); }
      return out(m.publicBank(m.need(bank).bank));
    }
    case 'export': { if (!args[0]) throw new Error('say which file to write'); if (o.plaintext) needPerson('an unencrypted export'); const data = m.exportBank(bank, o.plaintext ? { plaintext: true } : { passphrase: await passphrase(true) }); fs.writeFileSync(args[0], data, { mode: 0o600, flag: 'wx' }); return out({ file: args[0] }, `Wrote ${args[0]}${o.plaintext ? '. It is NOT encrypted.' : ', encrypted.'}`); }
    case 'import': { if (o.trusted) needPerson('vouching for a file'); const text = fs.readFileSync(args[0], 'utf8'); return out(await m.importBank(text, { name: o.name, trusted: o.trusted, passphrase: /export-encrypted/.test(text.slice(0, 200)) ? await passphrase() : undefined })); }
    case 'model': case 'embedder': case 'hears': case 'proxy': {
      const key = { model: 'llm', embedder: 'embedder', hears: 'ears', proxy: 'proxy' }[cmd];
      if (args[0] === 'off') { m.store.writeConfig({ [key]: undefined }); return out({ [key]: null }, 'Off.'); }
      if (!args[0]) return out(m.store.config[key] ?? null);
      needPerson('choosing where memory text is sent');
      const c = { provider: args[0], model: args[1], baseUrl: o['base-url'], apiKeyEnv: o['key-env'], ...(o.sees ? { sees: true } : {}) };
      const { makeLlm, makeEmbedder, makeEars, settings } = await import('./llm.js');
      ({ model: makeLlm, embedder: makeEmbedder, hears: makeEars, proxy: (x) => settings({ ...x, anyModel: true }, process.env) })[cmd](c);
      m.store.writeConfig({ [key]: c });
      if (cmd === 'proxy') return out(c, `On. Start "knot app", then point your app at http://127.0.0.1:7433/proxy/${encodeURIComponent(bank)}/v1 with a key from: knot token create --access write --bank "${bank}"`);
      if (cmd === 'hears') return out(c, `Sound you add will be sent to ${c.provider}.`);
      return out(c, `Memory text from every bank will now be sent to ${c.provider}${['ollama', 'lmstudio', 'llamacpp', 'vllm', 'litellm'].includes(c.provider) ? ' on this machine' : ''}. Secrets are removed first.${cmd === 'embedder' ? ' Run "forgetmeknot doctor --reembed" for what is already stored.' : ''}`);
    }
    case 'webhook': {
      if (args[0] === 'off') { m.store.writeConfig({ webhooks: [] }); return out({}, 'Off.'); }
      if (!args[0]) return out(m.store.config.webhooks ?? []);
      needPerson('adding a webhook');
      if (new URL(args[0]).protocol !== 'https:') throw new Error('a webhook needs an https address');
      m.store.writeConfig({ webhooks: [...(m.store.config.webhooks ?? []), { url: args[0], secretEnv: o['secret-env'] }] });
      return out(m.store.config.webhooks, 'Added. It sends event names and counts, never memory text.');
    }
    case 'mcp': { const { serveStdio } = await import('./mcp.js'); return serveStdio(m, bank, { readOnly: o['read-only'], tools: o.tools && o.tools !== 'all' ? o.tools.split(',').map((t) => t.trim()) : o.tools, also: o.also ?? [] }); }
    case 'install': {
      const i = await import('./install.js');
      const extra = [...(o['read-only'] ? ['--read-only'] : []), ...(o.tools ? ['--tools', o.tools] : []), ...(o.also ?? []).flatMap((x) => ['--also', x]), ...(o.bank ? ['--bank', o.bank] : [])];
      if (o.print) return out({ mcpServers: { forgetmeknot: i.serverEntry(extra) } });
      if (!args[0] || args[0] === 'list') { const on = new Map(i.connected().map((a) => [a.id, a.on])); return out([...on], Object.entries(i.AGENTS).map(([k, a]) => `${k.padEnd(16)} ${a.name.padEnd(28)} ${on.get(k) ? 'connected' : on.has(k) ? 'found' : ''}`).join('\n')); }
      const r = [];
      for (const a of args[0] === 'all' ? (o.remove ? Object.keys(i.AGENTS) : i.found()) : args) { try { r.push(i.install(a, { remove: o.remove, args: extra })); } catch (e) { if (args[0] !== 'all') throw e; r.push({ agent: a, error: e.message }); } }
      return out(r, r.filter((x) => x.changed || x.error || args[0] !== 'all' || !o.remove).map((x) => (x.error ? `${x.agent}: ${x.error}` : x.changed ? `${x.agent}: updated ${x.file}${x.backup ? ', old version kept beside it' : ''}` : `${x.agent}: nothing to change`)).join('\n') + (r.some((x) => x.changed) ? '\nRestart those agents.' : r.length ? '' : 'No known agent was found on this machine. See: knot install list'));
    }
    case 'token': {
      const s = await import('./server.js');
      if (args[0] === 'create') { if ((o.access ?? 'read') !== 'read') needPerson('a write or admin token'); const t = s.createToken(m.store, { name: o.name, access: o.access, banks: o.bank ? [o.bank] : ['*'], days: o.days ? +o.days : undefined }); return out(t, `${t.token}\nShown once. Access: ${t.access}, banks: ${t.banks.join(', ')}.`); }
      if (args[0] === 'revoke') return out({ revoked: s.revokeToken(m.store, args[1]) });
      return out((m.store.config.tokens ?? []).map(({ hash: _h, ...t }) => t));
    }
    case 'app': case 'serve': {
      const s = await import('./server.js');
      const tls = o['tls-cert'] ? { cert: fs.readFileSync(o['tls-cert']), key: fs.readFileSync(o['tls-key']) } : undefined;
      const srv = await s.createServer(m, { inContainer: process.env.FORGETMEKNOT_CONTAINER === '1', host: o.host, port: o.port ? +o.port : undefined, publicHost: o['public-host']?.toLowerCase(), tls });
      const base = `${tls ? 'https' : 'http'}://${o['public-host'] ?? '127.0.0.1'}:${srv.address().port}`;
      console.log(`Listening on ${base}`);
      if (person) {
        const t = s.createToken(m.store, { name: 'dashboard', access: 'admin', days: 1 });
        console.log(`Open: ${base}/#token=${t.token}\nThe link works until you stop the server. Press Ctrl+C to stop.`);
        const stop = () => { s.revokeToken(m.store, t.id); process.exit(0); };
        process.on('SIGINT', stop); process.on('SIGTERM', stop);
      } else console.log('Use a token from: forgetmeknot token create');
      return new Promise(() => {});
    }
    case 'audit': { const r = m.store.auditTail(+(o.max ?? 50)); return out(r, r.map(({ seq, at, op, ...x }) => `${String(seq).padStart(6)}  ${at}  ${op.padEnd(18)} ${JSON.stringify(x)}`).join('\n')); }
    case 'verify': { const r = m.store.verify(); if (!r.ok) process.exitCode = 1; return out(r, r.ok ? `OK. ${r.records} records and ${r.auditEntries} log entries are intact.` : `PROBLEMS FOUND\n${r.problems.map((p) => `  ${p}`).join('\n')}`); }
    case 'doctor': {
      if (o.reembed) return out(await m.reembed(bank));
      const c = m.store.config;
      const r = { data: m.store.file, key: m.store.keySource, integrity: m.store.verify().ok, model: c.llm ? `${c.llm.provider} ${c.llm.model}` : 'none (works without)', embedder: c.embedder ? `${c.embedder.provider} ${c.embedder.model}` : 'built in, on this machine', webhooks: c.webhooks?.length ?? 0, tokens: c.tokens?.length ?? 0, bank, exists: !!m.store.bankRow(bank) };
      return out(r, Object.entries(r).map(([k, v]) => `${k.padEnd(10)} ${v}`).join('\n'));
    }
    default: throw new Error(`unknown command "${cmd}". Run: knot help`);
  }
}

async function hook() {
  // Never block or break the agent: no output and exit 0 on any problem.
  const giveUp = setTimeout(() => process.exit(0), args[0] === 'save' ? 60_000 : 8_000);
  try {
    const input = JSON.parse(await stdin());
    m = new Forgetmeknot();
    const { runHook } = await import('./hooks.js');
    const r = await runHook(m, args[0], input);
    if (r) process.stdout.write(JSON.stringify(r));
  } catch (e) { if (process.env.FORGETMEKNOT_DEBUG) console.error(e); }
  clearTimeout(giveUp);
}

try { await main(); await m?.flush(); m?.close(); } catch (e) { console.error(`Error: ${e.message}`); if (process.env.FORGETMEKNOT_DEBUG) console.error(e); process.exit(1); }
