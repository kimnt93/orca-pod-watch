// Token usage from Claude Code transcripts on this computer. Only the message id, timestamp and
// the four usage numbers are kept; no other transcript content is held, returned or written.
// Claude Code repeats a message's usage on one line per content block, so each id counts once.
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { setImmediate as yieldNow } from 'node:timers/promises';

export const WINDOW_MS = 24 * 3600 * 1000;
const NEEDLE = Buffer.from('"output_tokens":');
const NEWLINE = 10;
// Longer lines are skipped; a reply's usage line is far shorter.
const BUFFER = 2 << 20;

// Claude Code names a project folder after the working directory it was started in.
export const projectKey = (path) => String(path).replace(/[^A-Za-z0-9]/g, '-');

const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);

export function usageOf(line) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const usage = entry?.message?.usage;
  const id = entry?.message?.id;
  const at = Date.parse(entry?.timestamp);
  if (entry?.type !== 'assistant' || !usage || typeof id !== 'string' || Number.isNaN(at)) return null;
  return {
    id,
    at,
    tokens: [
      count(usage.input_tokens), count(usage.output_tokens),
      count(usage.cache_read_input_tokens), count(usage.cache_creation_input_tokens),
    ],
  };
}

function transcripts(root, since) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const info = statSync(path);
          if (info.mtimeMs >= since) out.push({ path, size: info.size });
        } catch {
          // Removed while listing.
        }
      }
    }
  };
  walk(root);
  return out;
}

// Reads whole lines appended since `offset` and returns the new offset. One buffer serves every
// file, so a pass over hundreds of megabytes does not grow the process.
function readNew(path, offset, buffer, onLine) {
  const handle = openSync(path, 'r');
  try {
    let position = offset;
    let kept = 0;
    for (;;) {
      const read = readSync(handle, buffer, kept, buffer.length - kept, position);
      if (!read) break;
      position += read;
      const data = buffer.subarray(0, kept + read);
      const end = data.lastIndexOf(NEWLINE);
      if (end < 0) {
        kept = data.length === buffer.length ? 0 : data.length;
        continue;
      }
      let at = data.indexOf(NEEDLE);
      while (at >= 0 && at < end) {
        const stop = data.indexOf(NEWLINE, at);
        onLine(data.toString('utf8', data.lastIndexOf(NEWLINE, at) + 1, stop));
        at = data.indexOf(NEEDLE, stop);
      }
      kept = data.length - end - 1;
      buffer.copyWithin(0, end + 1, data.length);
    }
    return position - kept;
  } finally {
    closeSync(handle);
  }
}

export function createUsage({ root = join(homedir(), '.claude', 'projects'), now = Date.now } = {}) {
  const offsets = new Map();
  const messages = new Map();
  let scanned = false;
  let running = null;

  async function pass() {
    const since = now() - WINDOW_MS;
    const files = transcripts(root, since);
    const buffer = Buffer.allocUnsafe(BUFFER);
    for (const { path, size } of files) {
      let offset = offsets.get(path) ?? 0;
      if (size < offset) offset = 0;
      if (size === offset) continue;
      const project = relative(root, path).split(sep)[0];
      try {
        offsets.set(path, readNew(path, offset, buffer, (line) => {
          const found = usageOf(line);
          if (!found || found.at < since) return;
          const known = messages.get(found.id);
          if (!known) messages.set(found.id, { ...found, project });
          else known.tokens = known.tokens.map((value, i) => Math.max(value, found.tokens[i]));
        }));
      } catch {
        // Unreadable right now; the next pass tries again.
      }
      await yieldNow();
    }
    for (const [id, message] of messages) {
      if (message.at < since) messages.delete(id);
    }
    scanned = true;
  }

  function scan() {
    running ??= pass().finally(() => { running = null; });
    return running;
  }

  function totals() {
    const since = now() - WINDOW_MS;
    const empty = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, messages: 0 });
    const all = empty();
    const projects = new Map();
    for (const { at, project, tokens } of messages.values()) {
      if (at < since) continue;
      if (!projects.has(project)) projects.set(project, empty());
      for (const sum of [all, projects.get(project)]) {
        sum.input += tokens[0];
        sum.output += tokens[1];
        sum.cacheRead += tokens[2];
        sum.cacheWrite += tokens[3];
        sum.messages += 1;
      }
    }
    return { scanned, since, all, projects };
  }

  return { scan, totals };
}
