# Pod Watch

A live picture of your Orca bots, sessions and workers: who is working or waiting, what depends on
what (bot to bot, bot to worker, worker to item, item to pull request), what happened over the last
week, and how many Claude Code tokens were used in the last 24 hours.

![Header counts, the bot list, the flow graph and the history timeline](images/overview.png)

It is an Orca plugin (a right-sidebar panel and a `.podwatch` editor tab). The same page can also
run in a browser. It only reads, apart from opening a chat or workspace when you click.

> **Pod Watch runs its own code with the full access of your user account.** Orca does not
> sandbox it. See [Permissions](#permissions) for what it does with that access.

All pictures here show invented demo data (`node scripts/demo.js`).

## Install

Needs Orca 1.4.248 or newer, with the Orca CLI installed on the Orca host. It has been tested on
Linux with Orca 1.4.288 only. macOS is untested, and Windows is not expected to work: the CLI is
looked up under its Linux and macOS file names.

1. Turn plugins on: **Settings → Plugins → Turn on plugins** (on a host with no window,
   `orca plugin system on`).
2. Install it on the Orca host whose agents you want to see. It reads that machine only.
   ```sh
   orca plugin install kimnt93/pod-watch
   ```
3. The first run stops with `approval_required` and writes nothing. Read the list it prints, then
   run the command it gives, with `--approve <fingerprint>`.

### Check after installing

The page has been tested in a browser through a stand-in for Orca's panel bridge, not inside Orca.

1. `orca plugin list` shows `kimnt93.pod-watch` without an error.
2. The **Pod Watch** panel opens and lists your bots with their avatars. If it does not,
   `orca plugin logs kimnt93.pod-watch` says why.
3. The header counts match `orca bot list` and `orca worktree ps` (allow for the refresh times
   below).
4. Click a bot, then **Open chat in Orca**: that chat comes to the front.
5. Click a worker, then **Open workspace in Orca**: that workspace opens.
6. Close the panel: no `orca-ide` processes keep being started.

If Orca runs as `orca serve` with no window, `orca plugin open` and `orca plugin shot` are
documented to refuse. Whether a paired desktop shows a plugin installed on such a server has not
been tested.

## How to use

- Open the **Pod Watch** panel in the right sidebar. For the wide view, create a new `.podwatch`
  file (**Pod Watch board**) and open it.
- The header counts bots by state, working sessions, running workers, open pull requests and new
  Claude tokens. While something is still being read it shows `…`, and `?` if it could not be read.
- **Flow** draws what depends on what. Solid lines are relations Orca reports; dashed lines and `≈`
  marks are inferred, and hovering says why. **Live** shows the last hour, **24 h** the last day.
- **Sessions** and **Automations** list the same data as tables.
- **History** shows worker runs, mail, automation runs and items over 3 hours, 24 hours or 7 days.
- Click a bot to see only its own work and detail; click it again to show everything. Click any
  node for its last ask, last answer, pull request and status.
- Animation and polling stop when the page is hidden. "Reduce motion" is respected.

![One bot selected, with its detail panel](images/bot.png)

![The sessions table](images/sessions.png)

## Permissions

The manifest asks for **no capabilities**, but it needs `execution: trusted-worker`: a Node process
with **your user account's full access** to the Orca host. That is what lets it run the Orca CLI and
read the local files below. The panel itself is a sandboxed frame with no network.

The plugin makes no network request of its own and has no tracking. Clicking a pull request link
uses `shell.openExternal`, and Orca asks before it opens a new host.

### Orca commands it runs

Every call is a fixed argument list with no shell, ending in `--environment local --json`.

| Read | Refreshed about every |
|---|---|
| `worktree ps --limit 300` | 15 s |
| `orchestration inbox --limit 200 --full` | 45 s |
| `orchestration worker-list --limit 100 --full [--cursor …]` (2 pages) | 90 s |
| `bot list` | 2 min |
| `bot chats --bot NAME --all` | 3 min for active bots, 15 min for idle |
| `bot work list --bot NAME` | same |
| `bot item list --bot NAME --all --limit 100 [--cursor …]` (2 pages) | same |
| `automations list`, `automations runs --limit 100` | 5 min |

So a number on screen can be that old. Reads happen only while a page is asking.

To keep the cost down, reads that fall due together are answered by one short-lived process that
loads the installed Orca CLI once and calls it for each command in turn. This depends on how Orca
is laid out on disk (the Linux install was tested). If that does not match, or anything about it
fails, each command is run on its own as usual.

`orchestration inbox` reads mail without consuming or marking it. `orchestration check` is never
run.

Only on a click:

| Command | Effect |
|---|---|
| `bot chats open CHAT --bot NAME --focus` | shows that bot chat |
| `worktree activate --worktree id:ID` | the same as clicking the workspace in the sidebar, which can wake a sleeping agent there |

## Data it reads and writes

- What the commands above return, including the start of recent chat messages. Kept in memory only.
- `~/.claude/projects/**/*.jsonl` changed in the last 24 h: only each reply's id, time and four
  usage numbers are kept, in memory.
- `~/.orca/bots/*/bot.json` and `avatar.png`: shrunk to 64 px, in memory.
- It writes only a compiled-code cache for the CLI in `~/.cache/pod-watch/` (or
  `$XDG_CACHE_HOME/pod-watch/`). No chat text, usage or Orca data is written to disk or logged.

### What the token figure counts

Claude Code replies on the host in the last 24 hours, subagents included, each reply counted once.
"New" is input + output + cache write; cache reads are shown apart. A bot's figure covers its home
folder and the worktrees listed under it. Usage in other folders is in the total only. Other
harnesses (Codex and so on) are not counted, and nothing is estimated or priced.

Orca's own session history is not used: its total adds each reply once per transcript line, which
on the machine this was built on came to about 2.2 times the count by reply id.

## Limits

- A bot has no state of its own. It is derived from its sessions, items and workers.
- A worker has no task text, last ask or chat session. Where one other session shares its
  worktree, that session's text is shown and marked inferred.
- A Run mailbox names no bot, so mail through it is matched to a bot by inference.
- Chat ask and answer are cut to about 200 characters.
- Pull request state is what Orca last recorded. A closed item can still record it as open.
- No CLI command focuses a worker's chat tab, so a worker opens its workspace. Folder workspaces
  and closed chats cannot be opened.
- Sleeping agents and other computers can be missing.
- Lists are capped (200 dispatches and 200 messages read; 200 items per bot read, 200 items and 150
  workers drawn). The page warns when a read is cut.

## CPU and memory

CPU is a share of one core. CPU and memory include every `orca` process Pod Watch starts. The
median of three runs, with the range:

| Panel state | CPU | Memory, average | Memory, peak |
|---|---|---|---|
| Never opened | 0% | 51 MB | 51 MB |
| First minute open | 10% (8 to 10) | 117 MB (113 to 125) | 247 MB (241 to 254) |
| Open after that | 5% (4 to 6) | 115 MB (110 to 119) | 255 MB (252 to 257) |
| Closed again | 0% | 102 MB (95 to 104) | 102 MB |

Everything on screen was read 5 s after opening (3 to 6).

Measured on Linux with 16 cores, Node 26 and Orca 1.4.288, for 16 bots and about 5,800 Claude
replies in the last 24 hours, with other work loading the machine. The plugin's worker was driven
the way the panel polls it, outside Orca. Memory is resident size added up over the processes,
which counts shared pages more than once. More bots or longer transcripts cost more.

## Uninstall

```sh
orca plugin uninstall kimnt93.pod-watch
rm -rf ~/.cache/pod-watch
```

The first line removes the plugin and its approval. The second removes the compiled-code cache.

## Run in a browser

Needs Node 22 or newer. No packages to install.

```sh
git clone https://github.com/kimnt93/pod-watch && cd pod-watch
node server.js          # then open http://127.0.0.1:4777
```

`POD_WATCH_PORT` changes the port; `POD_WATCH_BIN` names the Orca CLI. The server binds 127.0.0.1
only, rejects other `Host` headers, accepts only `GET` and cannot open anything in Orca. Any
program or user on this computer can still reach that port and read what the page shows.

## Develop

```sh
npm test                # node:test, against a fake orca with invented data
npm run build           # after any change in ui/: inlines it into plugin/*.html
orca plugin validate .
node scripts/demo.js    # the browser version on made-up data
```

Releasing a version: [PUBLISHING.md](PUBLISHING.md).

## License

[MIT](LICENSE)
