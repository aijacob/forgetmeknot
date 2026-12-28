<p align="center"><img src="assets/logo.svg" width="180" alt="forgetmeknot logo: a forget-me-not flower tied from one rope, with a keyhole in the middle"></p>

<h1 align="center">forgetmeknot</h1>

**Long-term memory for AI agents that stays on your machine, encrypted, and does not believe everything it reads.**

Your coding agent forgets everything when the session ends. forgetmeknot keeps the decisions, conventions and fixes, and hands them back next time. There is no server to run, no database to host and no API key to buy.

The command is `knot`. If another tool on your machine already uses that name, `forgetmeknot` works the same.

```bash
npm install -g forgetmeknot
cd your-project
knot init              # learns from your docs and git history
knot install cursor    # or windsurf, gemini-cli, claude-desktop, opencode, codex
```

For agents with a plugin system, the repository is also a plugin. It adds the hooks:

```
/plugin marketplace add aijacob/forgetmeknot
/plugin install forgetmeknot@forgetmeknot
```

Needs Node 22.13 or newer. No other dependencies.

## What it does

```bash
knot remember "We moved the cart to Redis because cookies got too large"
knot recall "why redis?"
knot page Decisions
knot serve             # dashboard, this machine only
```

![The dashboard: the five loops of the knot filter memories by who they came from, and trusted notes are tied to a thread](assets/dashboard.png)

The five loops of the knot are the five places a memory can come from. Notes your agent trusts are tied to the thread. The rest hang loose.

- **Retain** splits text into facts, with names, dates and labels.
- **Recall** runs keyword, link, date and (if you add an embedder) meaning searches side by side, merges them and trims to a token budget.
- **Reflect** answers from several memories with citations. Without a model it hands sorted evidence to the agent that asked.
- **Beliefs** join facts that say the same thing, count the proof and keep the history when something changes.
- **Pages** keep a current answer to a standing question, such as "What did we decide, and why?"
- **Documents** hold manuals and guides the memory should treat as fact.

It works without any model. Add one if you like: `knot model ollama llama3.2` keeps it local, and 12 other providers are supported.

## Why it is built this way

An agent's memory is a good target. Plant one line in it and every later session reads that line. So each memory records where it came from, and that decides what it may do:

| Source | Shown automatically at session start | Found by search | Can change what you said |
|---|---|---|---|
| You | yes | yes | yes |
| Agent | yes | yes | no |
| Project files, git history | no | yes, labelled | no |
| Web pages, tool output, piped text | no | only if asked for | no |

Other defaults:

- **Encrypted on disk.** AES-256-GCM, one key per bank. The search index is never written to disk.
- **Secrets removed first.** 45 kinds of keys and personal data are cut before anything is saved or sent to a model.
- **Orders held back.** Text that reads like instructions to an agent goes to quarantine. Only you can release it.
- **Forget means forget.** Deleting a memory also removes it from beliefs, evidence, history and pages, and an agent cannot bring it back.
- **Tampering shows.** `knot verify` finds changed, moved, deleted or rolled-back data.
- **No open port.** The MCP server uses stdio. The optional HTTP API listens on this machine only and needs a token.
- **No telemetry.** Nothing leaves your machine unless you set up a model, an embedder or a webhook.

## What it does not protect against

- **An agent that is fooled and then writes the note itself.** If a web page persuades your agent, and the agent saves the claim as its own work, the memory carries agent trust. The tools ask agents to label outside text, but cannot force it.
- **Clever wording.** The order filter is a set of patterns. On 20 phrasings written after it was finished, it held back 6 when they came from outside, and 2 when they came from the agent. The source rules above are the real protection; the filter is an extra.
- **Someone logged in as you.** By default the key is a private file next to your settings. That protects copies, backups and synced folders, not a running account. Use a passphrase or your password manager through `keyCommand` for more.

The full list is in [docs/threat-model.md](docs/threat-model.md). This has not had an outside security review yet. If you can break it, see [SECURITY.md](SECURITY.md).

## Numbers

Measured on LoCoMo, a public set of long conversations. The question is simple: of the lines the dataset marks as evidence, how many does recall return? No model was used, so the cost is zero.

| | in the top 5 | top 10 | top 20 |
|---|---|---|---|
| All 1,536 questions | 60.4% | 69.3% | 76.6% |
| Single fact | 71.7% | 80.7% | 87.9% |
| About time | 69.0% | 76.2% | 81.3% |
| Several facts together | 27.8% | 39.4% | 49.6% |
| Open-ended | 27.5% | 32.8% | 39.3% |

Questions that need several facts are its weak spot. The link and date searches add less than one point over plain keyword search at the top 10.

**This is not the same thing as the question-answering accuracy other memory tools publish, so please do not put the numbers side by side.** Run it yourself with `npm run bench`.

Speed on a small cloud machine: a search takes about 3 ms in a bank of 600 memories and 25 ms at 10,000. The first search after a start takes about 0.1 s at 1,000 memories, 0.6 s at 10,000 and 4 s at 50,000, because the index is rebuilt in memory each time. Past 50,000 memories, use something else.

## Use it from code

```js
import { Forgetmeknot, wrapOpenAI } from 'forgetmeknot';

const memory = new Forgetmeknot();
await memory.retain('support', { content: 'Mira runs version 9 on Windows.', source: 'user' });
const { memories } = await memory.recall('support', 'what does Mira run?');

// or give an existing client memory
const client = wrapOpenAI(new OpenAI(), { memory, bank: 'support' });
```

There is a [Python client](clients/python/forgetmeknot.py) for the HTTP API. Run `knot help` for every command.

## Compared with Hindsight

[Hindsight](https://github.com/hindsightai/hindsight) gave this project its starting idea: retain, recall and reflect. It is the better choice for products with many users, very large memories, or files such as images and video. forgetmeknot shares no code with it and aims at one developer or a small team who want memory that is private and cheap to run. [The feature-by-feature list](docs/compared-to-hindsight.md) says what is missing here.

## License

Apache 2.0. The dashboard includes the Figtree typeface by Erik Kennedy, under the SIL Open Font License 1.1. Made by [Athul Iyju Jacob](https://athuliyjujacob.com).
