// Adds the MCP server to an agent's own settings file. Existing settings are kept and backed up first.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('./cli.js', import.meta.url));
const server = { command: process.execPath, args: [CLI, 'mcp'] };
const mac = process.platform === 'darwin', win = process.platform === 'win32';
export const AGENTS = {
  cursor: { file: (h) => path.join(h, '.cursor', 'mcp.json'), key: 'mcpServers' },
  windsurf: { file: (h) => path.join(h, '.codeium', 'windsurf', 'mcp_config.json'), key: 'mcpServers' },
  'gemini-cli': { file: (h) => path.join(h, '.gemini', 'settings.json'), key: 'mcpServers' },
  'claude-desktop': { file: (h) => (mac ? path.join(h, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') : win ? path.join(process.env.APPDATA ?? h, 'Claude', 'claude_desktop_config.json') : path.join(h, '.config', 'Claude', 'claude_desktop_config.json')), key: 'mcpServers' },
  opencode: { file: (h) => path.join(h, '.config', 'opencode', 'opencode.json'), key: 'mcp', value: { type: 'local', command: [server.command, ...server.args], enabled: true } },
  codex: { file: (h) => path.join(h, '.codex', 'config.toml'), toml: true },
};
export function install(agent, { home = os.homedir(), remove = false } = {}) {
  if (!Object.hasOwn(AGENTS, agent)) throw new Error(`unknown agent "${agent}". Use one of: ${Object.keys(AGENTS).join(', ')}`);
  const a = AGENTS[agent];
  const link = a.file(home);
  const file = fs.existsSync(link) ? fs.realpathSync(link) : link; // keep dotfile symlinks working
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  let next;
  if (a.toml) {
    const block = `[mcp_servers.forgetmeknot]\ncommand = ${JSON.stringify(server.command)}\nargs = ${JSON.stringify(server.args)}\n`;
    const rest = old.replace(/^\[mcp_servers\.forgetmeknot\]\n(?:(?!\[).*\n?)*/m, '');
    next = remove ? rest : `${rest.trimEnd()}${rest.trim() ? '\n\n' : ''}${block}`;
  } else {
    let c = {};
    if (old.trim()) { try { c = JSON.parse(old); } catch { throw new Error(`${file} is not plain JSON, so it was left alone. Add this yourself under "${a.key}": ${JSON.stringify({ forgetmeknot: a.value ?? server })}`); } }
    c[a.key] = { ...c[a.key] };
    if (remove) delete c[a.key].forgetmeknot; else c[a.key].forgetmeknot = a.value ?? server;
    next = `${JSON.stringify(c, null, 2)}\n`;
  }
  if (next === old) return { file, changed: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (old) fs.copyFileSync(file, `${file}.forgetmeknot-backup`);
  fs.writeFileSync(file, next);
  return { file, changed: true, backup: old ? `${file}.forgetmeknot-backup` : null };
}
