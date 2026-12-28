#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const HELP = `forgetmeknot: encrypted, local memory for AI agents

  init                          set up memory for this project and learn from its docs and git history
  remember <text>               save something (or pipe text in with -)
  recall <question>             search
  reflect <question>            answer from several memories, or list the evidence
  pages | page <name>           read the summary pages
  page set <name> --question    add a page        page delete <name>
  page export <folder>          write the pages as Markdown files (not encrypted)
  docs add <file>...            add documents the memory should treat as fact       docs list
  learn [--max 300]             read project docs and git history again
  list | show <id> | names | timeline | stats
  forget <id>...                delete for good. Also --document --entity --tag --before --all
  quarantine                    see memories held back for reading like orders
  quarantine release <id>...    let them through (needs a terminal)

  banks | bank create <name> [--template coding|personal|support] | bank set | bank clone <new> | bank delete
  export <file> | import <file> encrypted with a passphrase you type
  model <provider> <name>       use a model for extraction and answers    model off
  embedder <provider> <name>    use embeddings for search by meaning      embedder off
  webhook <url> [--secret-env]  webhook off
  mcp [--read-only]             run the MCP server over stdio
  install <agent>               add it to cursor, windsurf, gemini-cli, claude-desktop, opencode or codex
  serve [--port 7433]           dashboard and HTTP API, this machine only
  token create|list|revoke      access tokens for the HTTP API
  audit | verify | doctor

Common options: --bank <name> (default: this project)  --json  --tag  --source user|agent|repo|external`;

const opt = (type, multiple) => ({ type, ...(multiple ? { multiple } : {}) });
const { values: o, positionals: [cmd, ...args] } = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: {
      bank: opt('string'), json: opt('boolean'), help: opt('boolean'), version: opt('boolean'), tag: opt('string', true), source: opt('string'), context: opt('string'), at: opt('string'), document: opt('string'), entity: opt('string'), before: opt('string'), since: opt('string'), until: opt('string'),
      all: opt('boolean'), yes: opt('boolean'), external: opt('boolean'), trace: opt('boolean'), 'max-tokens': opt('string'), type: opt('string'), max: opt('string'), template: opt('string'), mission: opt('string'), directive: opt('string', true), skepticism: opt('string'), literalism: opt('string'), empathy: opt('string'), 'keep-days': opt('string'), off: opt('string', true), block: opt('boolean'), redact: opt('boolean'),
      question: opt('string'), text: opt('string'), refresh: opt('boolean'), plaintext: opt('boolean'), trusted: opt('boolean'), name: opt('string'), 'base-url': opt('string'), 'key-env': opt('string'), 'secret-env': opt('string'), 'read-only': opt('boolean'), port: opt('string'), host: opt('string'), 'public-host': opt('string'), 'tls-cert': opt('string'), 'tls-key': opt('string'), access: opt('string'), days: opt('string'), remove: opt('boolean'), reembed: opt('boolean'), 'no-learn': opt('boolean'),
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
      return out({ bank, ...r }, `Memory for this project is ready.\n  Bank       ${bank}\n  Learned    ${r.documents} documents, ${r.commits} commits${r.quarantined ? `\n  Held back  ${r.quarantined} passages that read like orders. See: forgetmeknot quarantine` : ''}\n  Key        ${{ file: path.join(m.store.dirs.config, 'master.key') + '  (back this up: without it the memory cannot be read)', env: 'from FORGETMEKNOT_KEY', passphrase: 'from your passphrase', command: 'from your key command' }[m.store.keySource]}\nNext: forgetmeknot install <agent>`);
    }
    case 'remember': {
      const piped = args[0] === '-';
      const content = piped ? await stdin() : args.join(' ');
      const r = await m.retain(bank, { content, source: piped && !o.source ? 'external' : source, context: o.context, tags: o.tag, timestamp: o.at, documentId: o.document, type: o.type });
      const red = Object.keys(r.redacted);
      return out(r, [`Saved ${r.stored}${r.duplicates ? `, ${r.duplicates} already known` : ''}.`, red.length && `Removed before saving: ${red.join(', ')}.`, r.quarantined && `Held back ${r.quarantined} that read like orders to an agent.`, piped && !o.source && 'Piped text is marked as outside text. Use --source to change that.'].filter(Boolean).join(' '));
    }
    case 'recall': {
      const r = await m.recall(bank, args.join(' '), { tags: o.tag, since: o.since, until: o.until, types: o.type ? [o.type] : undefined, maxTokens: o['max-tokens'], includeExternal: o.external, trace: o.trace });
      return out(r, `${table(r.memories, 'Nothing found.')}${r.hidden.external ? `\n${r.hidden.external} from outside sources left out. Add --external to see them.` : ''}`);
    }
    case 'reflect': { const r = await m.reflect(bank, args.join(' '), { tags: o.tag }); return out(r, r.model ? `${r.answer}\n\nFrom: ${r.citations.join(', ') || 'no memory cited'}  confidence ${r.confidence}` : table([...r.evidence.knowledge, ...r.evidence.observations, ...r.evidence.facts], 'Nothing found.')); }
    case 'pages': { const p = m.listPages(bank); return out(p, p.map((x) => `${x.name.padEnd(24)} ${x.question ?? ''}`).join('\n') || 'No pages.'); }
    case 'page': {
      const [sub, ...rest] = args;
      if (sub === 'set') { if (o.text !== undefined) needPerson('writing a page by hand'); return out(m.setPage(bank, rest.join(' '), { question: o.question, pinned: o.text })); }
      if (sub === 'delete') return out({ deleted: m.deletePage(bank, rest.join(' ')) });
      if (sub === 'export') { const f = await m.exportPages(bank, rest[0] ?? 'memory-pages'); return out(f, `Wrote ${f.length} files. They are not encrypted.`); }
      const p = await m.getPage(bank, args.join(' '), { refresh: o.refresh });
      return out(p, `# ${p.name}\n\n${p.text || 'Nothing yet.'}`);
    }
    case 'docs': {
      if (args[0] === 'add') { const r = []; for (const f of args.slice(1)) { const st = fs.statSync(f); if (!st.isFile()) throw new Error(`${f} is not a file`); const b = fs.readFileSync(f); if (b.includes(0)) throw new Error(`${f} is not a text file`); r.push(await m.addKnowledge(bank, { title: path.basename(f), text: b.toString(), uri: path.resolve(f), source, tags: o.tag })); } return out(r, r.map((x) => `${x.title}: ${x.passages} passages${x.quarantined ? `, ${x.quarantined} held back` : ''}`).join('\n')); }
      return out(m.listKnowledge(bank));
    }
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
      const d = { mission: o.mission, directives: o.directive, retentionDays: o['keep-days'] !== undefined ? +o['keep-days'] : undefined, disposition: Object.fromEntries(['skepticism', 'literalism', 'empathy'].filter((k) => o[k]).map((k) => [k, +o[k]])), defense: o.off || o.block || o.redact ? { ...(o.off ? { off: o.off.flatMap((x) => x.split(',')).filter(Boolean) } : {}), ...(o.block ? { mode: 'block' } : o.redact ? { mode: 'redact' } : {}) } : undefined };
      if (args[0] === 'create') return out(m.createBank(args[1], { template: o.template, ...d }));
      if (args[0] === 'set') { if (d.defense || d.directives) needPerson('changing defense or directives'); return out(m.updateBank(bank, d)); }
      if (args[0] === 'clone') return out(await m.cloneBank(bank, args[1]));
      if (args[0] === 'delete') { await confirm(`Delete the bank "${args[1] ?? bank}" and its key?`); return out({ deleted: m.deleteBank(args[1] ?? bank) }); }
      return out(m.publicBank(m.need(bank).bank));
    }
    case 'export': { if (!args[0]) throw new Error('say which file to write'); if (o.plaintext) needPerson('an unencrypted export'); const data = m.exportBank(bank, o.plaintext ? { plaintext: true } : { passphrase: await passphrase(true) }); fs.writeFileSync(args[0], data, { mode: 0o600, flag: 'wx' }); return out({ file: args[0] }, `Wrote ${args[0]}${o.plaintext ? '. It is NOT encrypted.' : ', encrypted.'}`); }
    case 'import': { if (o.trusted) needPerson('vouching for a file'); const text = fs.readFileSync(args[0], 'utf8'); return out(await m.importBank(text, { name: o.name, trusted: o.trusted, passphrase: /export-encrypted/.test(text.slice(0, 200)) ? await passphrase() : undefined })); }
    case 'model': case 'embedder': {
      const key = cmd === 'model' ? 'llm' : 'embedder';
      if (args[0] === 'off') { m.store.writeConfig({ [key]: undefined }); return out({ [key]: null }, 'Off.'); }
      if (!args[0]) return out(m.store.config[key] ?? null);
      needPerson('choosing where memory text is sent');
      const c = { provider: args[0], model: args[1], baseUrl: o['base-url'], apiKeyEnv: o['key-env'] };
      const { makeLlm, makeEmbedder } = await import('./llm.js');
      (cmd === 'model' ? makeLlm : makeEmbedder)(c);
      m.store.writeConfig({ [key]: c });
      return out(c, `Memory text from every bank will now be sent to ${c.provider}${['ollama', 'lmstudio', 'llamacpp'].includes(c.provider) ? ' on this machine' : ''}. Secrets are removed first.${cmd === 'embedder' ? ' Run "forgetmeknot doctor --reembed" for what is already stored.' : ''}`);
    }
    case 'webhook': {
      if (args[0] === 'off') { m.store.writeConfig({ webhooks: [] }); return out({}, 'Off.'); }
      if (!args[0]) return out(m.store.config.webhooks ?? []);
      needPerson('adding a webhook');
      if (new URL(args[0]).protocol !== 'https:') throw new Error('a webhook needs an https address');
      m.store.writeConfig({ webhooks: [...(m.store.config.webhooks ?? []), { url: args[0], secretEnv: o['secret-env'] }] });
      return out(m.store.config.webhooks, 'Added. It sends event names and counts, never memory text.');
    }
    case 'mcp': { const { serveStdio } = await import('./mcp.js'); return serveStdio(m, bank, { readOnly: o['read-only'] }); }
    case 'install': { const { install } = await import('./install.js'); const r = install(args[0], { remove: o.remove }); return out(r, r.changed ? `Updated ${r.file}.${r.backup ? ` The old version is in ${r.backup}.` : ''} Restart the agent.` : 'Nothing to change.'); }
    case 'token': {
      const s = await import('./server.js');
      if (args[0] === 'create') { if ((o.access ?? 'read') !== 'read') needPerson('a write or admin token'); const t = s.createToken(m.store, { name: o.name, access: o.access, banks: o.bank ? [o.bank] : ['*'], days: o.days ? +o.days : undefined }); return out(t, `${t.token}\nShown once. Access: ${t.access}, banks: ${t.banks.join(', ')}.`); }
      if (args[0] === 'revoke') return out({ revoked: s.revokeToken(m.store, args[1]) });
      return out((m.store.config.tokens ?? []).map(({ hash: _h, ...t }) => t));
    }
    case 'serve': {
      const s = await import('./server.js');
      const tls = o['tls-cert'] ? { cert: fs.readFileSync(o['tls-cert']), key: fs.readFileSync(o['tls-key']) } : undefined;
      const srv = await s.createServer(m, { host: o.host, port: o.port ? +o.port : undefined, publicHost: o['public-host']?.toLowerCase(), tls });
      const base = `${tls ? 'https' : 'http'}://${o['public-host'] ?? '127.0.0.1'}:${srv.address().port}`;
      console.log(`Listening on ${base}`);
      if (person) {
        const t = s.createToken(m.store, { name: 'dashboard', access: 'admin', days: 1 });
        console.log(`Dashboard: ${base}/#token=${t.token}\nThe link works until you stop the server. Press Ctrl+C to stop.`);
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
      const r = { data: m.store.file, key: m.store.keySource, integrity: m.store.verify().ok, model: c.llm ? `${c.llm.provider} ${c.llm.model}` : 'none (works without)', embedder: c.embedder ? `${c.embedder.provider} ${c.embedder.model}` : 'none (keyword search)', webhooks: c.webhooks?.length ?? 0, tokens: c.tokens?.length ?? 0, bank, exists: !!m.store.bankRow(bank) };
      return out(r, Object.entries(r).map(([k, v]) => `${k.padEnd(10)} ${v}`).join('\n'));
    }
    default: throw new Error(`unknown command "${cmd}". Run: forgetmeknot help`);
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
