export type Source = 'user' | 'agent' | 'repo' | 'external';
export interface Memory { id: string; type: 'world' | 'experience' | 'observation' | 'knowledge'; text: string; context?: string; date: string; source: Source; tags?: string[]; proof?: number; disputed?: number; outdated?: true; pinned?: true }
export type TagRule = string | { and: TagRule[] } | { or: TagRule[] } | { not: TagRule };
export interface Retain { content: string; source?: Source; context?: string; timestamp?: string | number | Date; tags?: string[]; metadata?: Record<string, unknown>; documentId?: string; updateMode?: 'replace' | 'append'; type?: 'world' | 'experience'; names?: string[]; keep?: 'lines' | 'whole'; extract?: boolean; dryRun?: boolean }
export interface Retained { stored: number; ids: string[]; duplicates: number; quarantined: number; redacted: Record<string, number>; observations: number; replaced: number; model: boolean }
export interface Planned { dryRun: true; stored: number; duplicates: number; quarantined: number; redacted: Record<string, number>; memories: { text: string; type: string; tags: string[]; names: string[]; labels: string[]; held?: string[] }[] }
export interface RecallOptions { types?: string[]; tags?: string[]; tagsMatch?: 'any' | 'all' | 'none' | 'exact'; tagGroups?: TagRule; includeUntagged?: boolean; since?: string; until?: string; asOf?: string; maxTokens?: number; limit?: number; budget?: 'low' | 'mid' | 'high'; minTrust?: Source; includeExternal?: boolean; minScore?: number; deep?: boolean; dedup?: boolean; include?: ('source' | 'names' | 'evidence')[]; trace?: boolean }
export interface Recalled { memories: (Memory & { score: number; why?: Record<string, number>; original?: string; names?: string[] })[]; tokens: number; fit: 'strong' | 'partial' | 'weak' | 'none'; hidden: { external: number; quarantined: number }; asOf?: string }
export interface Task { id: string; text: string; state: 'open' | 'doing' | 'done'; needs: string[]; note: string; weight: number; source: Source; made: number; changed: number }
export interface Turn { role: 'user' | 'assistant' | 'tool'; content: string; key?: string; at?: string | number; name?: string }
export type Llm = (system: string, user: string) => Promise<unknown>;
export type Embedder = (texts: string[]) => Promise<Float32Array[]>;

export class Forgetmeknot {
  constructor(options?: { dirs?: { data: string; config: string }; env?: Record<string, string | undefined>; llm?: Llm | Record<string, unknown> | null; embedder?: Embedder | Record<string, unknown> | null });
  createBank(name: string, options?: Record<string, unknown>): Record<string, unknown>;
  updateBank(name: string, patch: Record<string, unknown>): Record<string, unknown>;
  renameBank(name: string, next: string): Record<string, unknown>;
  deleteBank(name: string): boolean;
  listBanks(): { name: string; [key: string]: unknown }[];
  retain(bank: string, input: Retain & { dryRun: true }): Promise<Planned>;
  retain(bank: string, input: string | Retain): Promise<Retained>;
  recall(bank: string, query: string, options?: RecallOptions): Promise<Recalled>;
  recallAcross(banks: string[], query: string, options?: RecallOptions): Promise<Recalled>;
  reflect(bank: string, query: string, options?: { maxTokens?: number; minTrust?: Source; rounds?: number; tags?: string[]; schema?: object }): Promise<Record<string, unknown>>;
  addFile(bank: string, file: string, options?: { source?: Source; tags?: string[]; title?: string; data?: Uint8Array }): Promise<{ title: string; passages: number; quarantined: number }>;
  addPageFromWeb(bank: string, url: string, options?: { tags?: string[]; title?: string }): Promise<{ title: string; passages: number; quarantined: number }>;
  addKnowledge(bank: string, doc: { title: string; text: string; uri?: string | null; source?: Source; tags?: string[] }): Promise<{ title: string; passages: number; quarantined: number }>;
  forget(bank: string, what: { ids?: string[]; document?: string; entity?: string; tag?: string; before?: string; all?: boolean }): { forgotten: number };
  retire(bank: string, ids: string | string[], options?: { reason?: string }): { retired: number };
  restore(bank: string, ids: string | string[]): { restored: number };
  edit(bank: string, id: string, text: string, options?: { source?: Source }): Memory;
  pin(bank: string, id: string, on?: boolean): Memory;
  list(bank: string, options?: Record<string, unknown>): { total: number; items: Memory[] };
  get(bank: string, id: string): Memory & Record<string, unknown>;
  about(bank: string, name: string): { name: string; type: string; total: number; memories: Memory[] };
  graph(bank: string, options?: { limit?: number; minTrust?: Source; asOf?: string }): { nodes: Record<string, unknown>[]; links: Record<string, unknown>[] };
  forFile(bank: string, path: string, options?: { limit?: number; minTrust?: Source }): Memory[];
  profile(bank: string, options?: { maxTokens?: number; days?: number }): Promise<{ lasting: Memory[]; recent: Memory[] }>;
  /** Off the record: nothing agents do is saved until resume(), or for so many hours. */
  pause(bank: string, options?: { hours?: number; notes?: boolean }): { on: boolean; notes: boolean; since?: string; until?: string | null };
  resume(bank: string): { on: boolean; notes: boolean };
  /** Marks notes that name a file which changed or went away after the note was written. */
  checkMoved<T extends { id: string; text: string }>(bank: string, memories: T[], root?: string): (T & { moved?: { changed?: string[]; gone?: string[] } })[];
  recap(bank: string, options?: { days?: number; until?: string }): Record<string, unknown>;
  review(bank: string): { total: number; counts: Record<string, number>; items: Record<string, unknown>[] };
  tasks(bank: string, options?: { all?: boolean }): (Task & { waitsFor: string[] })[];
  setTask(bank: string, task: Partial<Task>, options?: { source?: Source }): Task;
  addTurns(bank: string, session: string, turns: Turn[], options?: { title?: string; project?: string }): { session: string; added: number; turns: number };
  sessions(bank: string, options?: { limit?: number }): Record<string, unknown>[];
  session(bank: string, id: string, options?: { from?: number; limit?: number }): Record<string, unknown>;
  searchSessions(bank: string, query: string, options?: Record<string, unknown>): Record<string, unknown>[];
  setPage(bank: string, name: string, page: { question?: string; pinned?: string | null; trigger?: 'read' | 'hourly' | 'daily' | 'manual'; tags?: string[]; maxTokens?: number }): unknown;
  getPage(bank: string, name: string, options?: { refresh?: boolean }): Promise<{ name: string; text: string; updated: string | null; stale?: boolean }>;
  exportBank(bank: string, options: { passphrase: string } | { plaintext: true }): string;
  backup(file: string, passphrase: string): { file: string; banks: number; memories: number };
  restoreBackup(file: string, passphrase: string): { restored: string[]; skipped: string[] };
  close(): void;
}
/** Turns memories into a block that is safe to put in a prompt. */
export function envelope(memories: { id: string; text: string; source?: string; date?: string }[], options?: { note?: string }): string;
export function wrapOpenAI<T extends object>(client: T, options: { memory: Forgetmeknot; bank: string; maxTokens?: number; minTrust?: Source; retain?: boolean }): T;
export function wrapAnthropic<T extends object>(client: T, options: { memory: Forgetmeknot; bank: string; maxTokens?: number; minTrust?: Source; retain?: boolean }): T;
export function memoryTools(memory: Forgetmeknot, bank: string): { name: string; description: string; parameters: object; execute(input: Record<string, string>): Promise<string> }[];
export function syncFolder(memory: Forgetmeknot, bank: string, dir: string, options?: { source?: Source; pages?: boolean; only?: string[] | 'all' }): Promise<{ added: number; changed: number; removed: number; held: number; skipped: { file: string; why: string }[] }>;
export function bringIn(memory: Forgetmeknot, bank: string, text: string, options?: { trusted?: boolean }): Promise<{ chats: number; memories: number; held: number }>;
export function bringHindsight(memory: Forgetmeknot, bank: string, url: string, theirs: string, options?: { token?: string; trusted?: boolean }): Promise<{ memories: number; held: number; known: number }>;
export function bringClaudeMem(memory: Forgetmeknot, bank: string, options?: { file?: string; project?: string }): Promise<{ memories: number; held: number; projects: string[] }>;
export function bringSessions(memory: Forgetmeknot, options?: { project?: string; max?: number }): Promise<{ sessions: number; memories: number; banks: string[]; agents: Record<string, number> }>;
export function redact(text: string, options?: { off?: string[] }): { text: string; found: { rule: string; count: number }[] };
export function inspect(text: string, options?: { strict?: boolean }): string[];
export function createServer(memory: Forgetmeknot, options?: { host?: string; port?: number; publicHost?: string; tls?: { cert: Uint8Array; key: Uint8Array } }): Promise<import('node:http').Server>;
export function createToken(store: unknown, options?: { name?: string; access?: 'read' | 'write' | 'admin'; banks?: string[]; days?: number }): { token: string; id: string };
export function mcpHandler(memory: Forgetmeknot, bank: string, options?: { readOnly?: boolean; tools?: 'core' | 'all' | string[]; also?: string[] }): (message: unknown) => Promise<unknown>;
