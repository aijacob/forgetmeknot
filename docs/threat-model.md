# Threat model

## What is protected

The text of your memories, what an agent does because of them, and the rest of your machine.

## Attackers and what stops them

| Attacker | Tries to | What stops it |
|---|---|---|
| A web page, issue or email the agent reads | Plant a note that later sessions obey | Outside text is stored with the lowest trust. It is never added to a session automatically, needs an explicit option to appear in search, and cannot replace, outvote or change anything more trusted |
| The same | Break out of the notes block in a prompt | Notes are JSON lines with angle brackets escaped, inside a tag that carries a random code |
| A cloned repo | Read another project's memory | The bank name comes from the folder path. The repo's settings and remote address are ignored, and a forged worktree link is checked against the repo it claims |
| The same | Run code through git settings | Git runs with hooks, pagers, signature programs, fsmonitor and lazy fetch switched off |
| Someone with a copy of the data folder | Read it | AES-256-GCM with a key per bank. The master key lives in a different folder |
| Someone who can write to the data folder | Change, move, remove or roll back memories | Each row is bound to its id and bank, each bank has a digest of its rows, and the log is a keyed hash chain with an anchor kept in the settings folder |
| A web page in your browser | Call the local HTTP API | Token on every request, exact Host and Origin checks, no CORS |
| Text shown in the app | Run as script | Set as text only. The page's policy allows its own files and nothing else, and forbids turning strings into HTML |
| A crafted document or web page | Freeze or crash the app, or unpack to a huge size | Files are read in a separate thread with a time and memory limit, and every unpacked part is capped |
| The same | Hide orders in text people cannot see | Hidden elements are dropped before reading, and web pages always count as outside text |
| A web address given to the memory | Reach your internal network | https only, private addresses refused after DNS, and every redirect is checked again |
| Tool output inside a stored conversation | Come back later as a memory | It is kept for reading only. Lines that read like orders are left out of search |
| Another agent's session file | Turn what a tool printed into a memory | Tool output is never learned from. What an agent said after using a shell or the web counts as project text at most |
| A file name in a cloned repo | Slip words into the warning about changed files | Only names that already stand in the note are repeated |
| An app that uses the proxy | Take your provider key | The key stays in this process. The app only has a token for one bank |
| Someone who can change a shared file | Slip in notes or read them | The file is encrypted and authenticated. What comes in counts as an agent's note at most |
| A webhook address | Reach your internal network | https only, private addresses refused after DNS, no redirects |
| An agent using the MCP tools | Pick another bank, speak as you, release held notes | The bank is fixed at start, the user source is refused, and release is not offered |
| An agent using the command line | The same | Commands that need a person check for a real terminal and refuse inside known agent shells |

## What is not stopped

1. **A fooled agent that lies about the source.** It can save an outside claim as its own. That note has agent trust and can appear in later sessions, labelled as coming from the agent.
2. **Wording the order filter does not know.** See the numbers in the README.
3. **Code running as you.** It can read the key file, or fake a terminal. Use a passphrase or `keyCommand` to raise the bar.
4. **Memory and swap.** Keys and text are in the process's memory while it runs.
5. **Your backups.** Forgetting removes data from the live database. Old backups keep their encrypted copy. A bank you delete stays readable in a backup to anyone who also has the master key.
6. **What the file reveals.** Someone with the data folder can see how many banks and rows there are, their sizes and their order, but not names, text or dates.
7. **Rolling back everything.** Restoring the data folder and the settings folder together to an older point is not detected.
8. **The model you choose.** If you set one up, memory text goes to it. Secrets are removed first, but the rest is readable by that provider.
9. **Secrets in shapes the filter does not know.** A password written as ordinary words will be saved.

10. **Stored conversations.** They hold what was said, with secrets removed. They are encrypted and deleted after 30 days by default. Turn them off with `keepSessions: false` in the settings file.
11. **Plain files you ask for.** `knot page export` and folder sync with `--pages` write readable Markdown.

## Forgotten text

To stop an agent bringing back something you deleted, the bank keeps a short hash of each deleted line, inside its encrypted settings. Deleting the bank removes those too.
