# Compared with Hindsight

Written after reading Hindsight's source code as of 28 December 2026: its search, extraction, belief, name matching, session and defense code, its coding-agent plugin, its dashboard and its documentation. It is a large project, over 200,000 lines of Python in the API alone, and not every line was read. forgetmeknot was written from scratch and shares no code with it.

## Both have it

| | Hindsight | forgetmeknot |
|---|---|---|
| Retain, recall, reflect | Needs a language model to extract facts | Works without one, better with one |
| Search | Meaning, words, links, time, reranker | The same. Models are built in and run offline |
| Beliefs | Written by a language model, very fluent | Joined by rules. Plainer wording, exact quotes |
| Looking back in time | Ranks by a time window | Rebuilds the bank as it stood on a day |
| Pages | Folders, search, schedules, history | The same, plus Markdown and Obsidian export |
| Editing, setting aside, restoring | Yes | Yes |
| Categories | Entity labels, chosen by a model | Sorted by words and meaning, no model |
| Merging spellings of a name | Automatic | Suggested, you decide |
| Conversations | Kept, searched, live hints | Kept, searched, notes on files and errors |
| Files | More formats, video search, OCR | PDF, Office, EPUB, web. Images and sound through a model |
| Coding agents | 23 | 25 |
| MCP tools | Over 50 | 38, of which 16 are on by default |
| Rules, mission, judgement, templates | Yes | Yes |
| Trial run before saving | Yes | Yes, live while you type |
| Background tasks, safe retries, webhooks, metrics, OpenAPI | Yes | Yes |
| Dashboard | Yes, in several languages | Yes, English only |
| Proxy for other apps | Through LiteLLM | Built in |
| Clients | Python, TypeScript, Go, Rust | JavaScript with types, Python |

## The difference in safety

| | Hindsight, open source version | forgetmeknot |
|---|---|---|
| Secrets removed | Off until you switch it on for a bank | On from the start |
| Text that gives orders to agents | Its code says such detectors belong to the cloud version | Held back, on from the start |
| Trust by source | No | Four levels, and they limit what a memory may do |
| Encryption of stored text | None in its code, left to the database or disk | Built in, a key per bank |
| Access | One key or an extension | Tokens per bank and level |
| Changed or rolled-back data | Not detected | Detected |

## Only here

Trust levels, quarantine, encryption, tamper checks, forgetting that lasts and reaches conversations, a map with a time line, one review list, notes that say when the code behind them changed, going off the record, tasks between sessions, recaps, notes when a command fails, credit for notes that helped, two-way sharing through one encrypted file, folder and vault sync, imports from other memory tools.

## Only there

- Video search, OCR, and page images as search results
- PostgreSQL and Oracle storage, several workers, Helm charts, banks of millions of memories
- Its own trained decision, reranking and embedding models
- Beliefs kept separately per user or team inside one bank
- 49 ready integrations with frameworks and apps. Here, one set of plain functions, the proxy and MCP cover most of them, with less convenience
- Tracing through OpenTelemetry, batch APIs, and dozens of tuning settings
- Go and Rust clients, a dashboard in several languages
- A hosted cloud, single sign-on and support contracts
- Published question-answering scores. forgetmeknot has only been measured on retrieval

## Tried and left out

Hindsight steps from the best hits to similar and causally linked facts. That was built here too and did not help. See [benchmarks.md](benchmarks.md) for this and other ideas that were measured and dropped.

## Ideas taken from others

Reading the source of other projects shaped several parts. No code was copied. Validity over time comes from Graphiti, links between notes and folder sync from Basic Memory, notes on opening a file and `<private>` tags from claude-mem, tasks and strength from agentmemory, a profile call from Supermemory, and keeping conversations word for word from MemPalace. Reading the past sessions of several agents comes from deja-vu, whose notes on session formats were a great help, and going off the record from Glen. Warning about changed files answers a finding of [MemDev-Bench](https://arxiv.org/abs/2610.27524): agents tend to follow old notes without checking them.
