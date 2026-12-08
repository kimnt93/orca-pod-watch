# Agent Monitor

A live picture of the Orca bots, sessions and workers on this computer: who is working or
waiting, what depends on what (bot to bot, bot to worker, worker to item, item to PR), what
happened over the last week, and how many Claude Code tokens were used in the last 24 hours.

It is an Orca plugin (a right-sidebar panel and a `.agentmonitor` editor tab). The same page can
also run in a browser. It only reads, apart from opening a chat or workspace when you click.

- Click a bot to see only its detail and flow; click it again to show everything.
- Solid lines are relations Orca reports. Dashed lines and `≈` marks are inferred; hover to see why.
- Animation and polling stop when the page is hidden. "Reduce motion" is respected.

## Install in Orca

Needs Orca 1.4.248 or newer (built on 1.4.288) with the `orca-ide` command on the Orca host.

1. Plugins must be on: **Settings → Plugins → Turn on plugins** (on a host with no window,
   `orca plugin system on`).
2. Install from GitHub or from a clone:
   ```sh
   orca plugin install kimnt93/orca-monitor      # private repo: sign Git in on the Orca host first
   orca plugin install /path/to/orca-monitor     # or a local folder
   ```
3. The first run stops with `approval_required` and writes nothing. Read the list it prints, then
   run the command it gives, with `--approve <fingerprint>`.
4. Open the **Agent Monitor** panel in the right sidebar. For the wide view, create a new
   `.agentmonitor` file and open it.

Update with `orca plugin update`, remove with `orca plugin uninstall`.

Install it on the Orca host whose agents you want to see: it reads that machine only.

If Orca runs as `orca serve` with no window, `orca plugin open` and `orca plugin shot` are
documented to refuse. Whether a paired desktop shows a plugin installed on such a server has not
been tested.

### Check after installing

The page has been tested in a browser through a stand-in for Orca's panel bridge, not inside Orca.

1. `orca plugin list` shows `kimnt93.agent-monitor` without an error.
2. The **Agent Monitor** panel opens and lists your bots with their avatars. If it does not,
   `orca plugin logs kimnt93.agent-monitor` says why.
3. The header counts match `orca bot list` and `orca worktree ps` (allow for the refresh times
   below).
4. Click a bot, then **Open chat in Orca**: that chat comes to the front.
5. Click a worker, then **Open workspace in Orca**: that workspace opens.
6. Close the panel: no `orca-ide` processes keep being started.

## Run in a browser

Needs Node 22 or newer. No packages to install.

```sh
node server.js          # then open http://127.0.0.1:4777
```

`ORCA_MONITOR_PORT` changes the port; `ORCA_MONITOR_BIN` names the Orca CLI. The server binds
127.0.0.1 only, rejects other `Host` headers, accepts only `GET` and cannot open anything in Orca.
Any program or user on this computer can still reach that port and read what the page shows.

## Permissions

The manifest asks for **no capabilities**. It does need `execution: trusted-worker`: a Node
process with your user account's full access, not a sandbox. That is what lets it run the Orca CLI
and read the two kinds of local file below. The panel itself is a sandboxed frame with no network.
Clicking a PR link uses `shell.openExternal`, and Orca asks before it opens a new host.

The plugin makes no network request of its own.

### Orca commands it runs

Every call is a fixed argument list with no shell, ending in `--environment local --json`.

| Read | Refreshed at most every |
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

`orchestration inbox` reads mail without consuming or marking it. `orchestration check` is never
run.

Only on a click:

| Command | Effect |
|---|---|
| `bot chats open CHAT --bot NAME --focus` | shows that bot chat |
| `worktree activate --worktree id:ID` | the same as clicking the workspace in the sidebar, which can wake a sleeping agent there |

### Files it reads and writes

- `~/.claude/projects/**/*.jsonl` changed in the last 24 h: only each reply's id, time and four
  usage numbers are kept, in memory.
- `~/.orca/bots/*/bot.json` and `avatar.png`: shrunk to 64 px, in memory.
- Writes only a compiled-code cache for the CLI in `~/.cache/orca-monitor/` (or
  `$XDG_CACHE_HOME`). No chat text, usage or Orca data is written to disk or logged.

## What the token figure counts

Claude Code replies on this computer in the last 24 hours, subagents included, each reply counted
once. "New" is input + output + cache write; cache reads are shown apart. A bot's figure covers its
home folder and the worktrees listed under it. Usage in other folders is in the total only. Other
harnesses (Codex and so on) are not counted, and nothing is estimated or priced.

Orca's own session history is not used: its total adds each reply once per transcript line, which
on this machine came to about 2.2 times the count by reply id.

## What the CLI and the plugin cannot give

- A bot has no state of its own. It is derived from its sessions, items and workers.
- A worker has no task text, last ask or chat session. Where one other session shares its
  worktree, that session's text is shown and marked inferred.
- A Run mailbox names no bot, so mail through it is matched to a bot by inference.
- Chat ask and answer are cut to about 200 characters.
- PR state is what Orca last recorded. A closed item can still record its PR as open.
- No CLI command focuses a worker's chat tab, so a worker opens its workspace. Folder workspaces
  and closed chats cannot be opened.
- Sleeping agents and other computers can be missing.
- Lists are capped (200 dispatches and 200 messages read; 200 items per bot read, 200 items and 150
  workers drawn). The page warns when a read is cut.

## Cost

Measured on 2026-12-08 on the plugin worker, run through a local stand-in for Orca's panel bridge,
with 16 bots and 90 sessions. CPU is the worker plus the CLI processes it started
(`/proc/<pid>/stat`); memory is resident size sampled twice a second.

| State | CPU, share of one core | Memory |
|---|---|---|
| No panel open | about 0% | 60 MB |
| Panel open, first minute | 50–70% | peak about 400 MB |
| Panel open, after that | about 7% | worker 110 MB, peak 265 MB while a CLI call runs |
| Panel closed again | 0% | 125 MB, no child processes |

The browser tab's own cost is not included.

## Develop

```sh
npm test          # node:test, against a fake orca with invented data
npm run build     # after any change in ui/: inlines it into plugin/*.html
orca plugin validate .
```
