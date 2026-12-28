# Compared with Hindsight

Based on Hindsight's own README and pricing page, read on 29 December 2026. forgetmeknot was written from scratch and shares no code with it.

## Here too

| Hindsight | forgetmeknot |
|---|---|
| Retain, recall, reflect | Same three, and none of them needs a model |
| Semantic, keyword, graph and time search | Keyword, links and time are built in. Meaning search needs an embedder you choose |
| Observations with evidence and proof count | Beliefs, with the same idea plus trust rules |
| Mental models and pages | Pages |
| Knowledge banks | Documents, text files only |
| Banks, missions, directives, disposition, templates | Yes, 4 templates |
| LLM wrappers | OpenAI and Anthropic clients in JavaScript. Streamed replies are not saved |
| MCP server | Over stdio by default, HTTP optional |
| Coding agents | One plugin with hooks, MCP settings for 6 more |
| Memory Defense | On from the start, for every bank |
| Dashboard, webhooks, metrics, audit log, OpenAPI | Yes, smaller |
| 25+ model providers | 13, including any OpenAI-style address |
| Export and import | Encrypted by default |

## Only here

- Encrypted storage without a database server
- Trust levels that decide what a memory may do
- Quarantine for text that reads like orders
- Tamper and rollback checks
- Forgetting that reaches beliefs, history and pages, and lasts

## Only there

- Images, audio, video, PDF and Office files
- Its own decision, rerank and embedding models, and a learned reranker
- PostgreSQL and Oracle storage, Helm charts, very large banks
- 60+ ready integrations, against the handful here
- A hosted cloud, SSO, support contracts
- Published question-answering scores. forgetmeknot has not been measured that way
