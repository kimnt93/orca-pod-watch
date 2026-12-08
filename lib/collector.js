import { LIMITS, isSafeName } from './commands.js';

const TTL = Object.freeze({
  worktrees: 15_000,
  inbox: 45_000,
  workers: 90_000,
  bots: 120_000,
  botActive: 180_000,
  botIdle: 900_000,
  automations: 300_000,
});
// A batch costs one process however many reads it holds, so what falls due soon goes along.
const SOON = 10_000;

async function paged(run, command, params, key, pages) {
  const rows = [];
  let cursor;
  let result;
  for (let page = 0; page < pages; page += 1) {
    result = await run(command, { ...params, cursor });
    rows.push(...(result[key] ?? []));
    cursor = result.nextCursor ?? result.page?.nextCursor;
    if (!cursor) break;
  }
  return { rows, truncated: Boolean(cursor), total: result.page?.total };
}

// Pull-based: orca is called only because somebody asked for data a moment ago. There are no
// timers here, so a closed page costs nothing. Memory cache only.
export function createCollector({ client, ttlScale = 1, concurrency = 2, watchMs = 15_000 }) {
  const cache = new Map();
  const queue = [];
  const busy = new Set();
  let active = 0;
  let version = 0;
  let wantedAt = -Infinity;

  function botNames() {
    return (cache.get('bots')?.value?.bots ?? []).map((b) => b.name).filter(isSafeName);
  }

  function activeBots() {
    const worktrees = cache.get('worktrees')?.value?.worktrees ?? [];
    return new Set(worktrees
      .filter((w) => w.bot && (w.agents ?? []).some((a) => a.state !== 'done'))
      .map((w) => w.bot));
  }

  function jobs() {
    const run = (command, params) => client.run(command, params);
    const list = [
      ['bots', TTL.bots, () => run('bots')],
      ['worktrees', TTL.worktrees, () => run('worktrees')],
      ['inbox', TTL.inbox, () => run('inbox')],
      ['workers', TTL.workers,
        () => paged(run, 'workers', {}, 'workers', LIMITS.workerPages)],
      ['automations', TTL.automations, () => run('automations')],
      ['automationRuns', TTL.automations, () => run('automationRuns')],
    ];
    const hot = activeBots();
    for (const name of botNames()) {
      const ttl = hot.has(name) ? TTL.botActive : TTL.botIdle;
      list.push(
        [`chats:${name}`, ttl, () => run('chats', { name })],
        [`work:${name}`, ttl, () => run('work', { name })],
        [`items:${name}`, ttl,
          () => paged(run, 'items', { name }, 'items', LIMITS.itemPages)],
      );
    }
    return list;
  }

  function idle() {
    wantedAt = -Infinity;
    queue.splice(0).forEach(([key]) => busy.delete(key));
  }

  function pump() {
    if (Date.now() - wantedAt > watchMs) {
      idle();
      return;
    }
    // Two at a time only to fill the page; refreshes run one by one to keep memory low.
    while (active < (queue.some(([key]) => !cache.has(key)) ? concurrency : 1) && queue.length > 0) {
      const [key, , fetch] = queue.shift();
      active += 1;
      fetch()
        .then((value) => cache.set(key, { value, at: Date.now(), tried: Date.now() }))
        .catch((error) => {
          // Keep the last good value and show that it is stale.
          cache.set(key, {
            ...cache.get(key),
            tried: Date.now(),
            error: { code: error.code ?? 'error', message: error.message },
          });
        })
        .finally(() => {
          active -= 1;
          busy.delete(key);
          version += 1;
          // The first answers name the bots, so the per-bot reads are queued as they arrive.
          schedule();
        });
    }
  }

  function schedule() {
    if (Date.now() - wantedAt > watchMs) return idle();
    const now = Date.now();
    const dueIn = ([key, ttl]) => {
      const tried = cache.get(key)?.tried;
      return tried === undefined ? 0 : tried + ttl * ttlScale - now;
    };
    const free = jobs().filter(([key]) => !busy.has(key));
    if (free.some((job) => dueIn(job) <= 0)) {
      for (const job of free.filter((job) => dueIn(job) <= SOON * ttlScale)) {
        busy.add(job[0]);
        queue.push(job);
      }
    }
    return pump();
  }

  function pull() {
    wantedAt = Date.now();
    schedule();
    return version;
  }

  // Reads that have given nothing to show yet: still to be tried, or tried without a value.
  function absent(names) {
    const pending = [];
    const missing = [];
    const check = (key) => {
      const entry = cache.get(key);
      if (!entry) pending.push(key);
      else if (entry.value === undefined) missing.push(key);
    };
    ['bots', 'worktrees', 'inbox', 'workers', 'automations', 'automationRuns'].forEach(check);
    for (const group of ['chats', 'work', 'items']) {
      // Until the bots are known, none of their reads can have answered.
      if (cache.get('bots')?.value) names.forEach((name) => check(`${group}:${name}`));
      else (cache.has('bots') ? missing : pending).push(group);
    }
    return { pending, missing };
  }

  function raw() {
    const names = botNames();
    const value = (key) => cache.get(key)?.value;
    const perBot = (prefix) => Object.fromEntries(
      names.map((name) => [name, value(`${prefix}:${name}`)]).filter(([, v]) => v),
    );
    return {
      bots: value('bots'),
      worktrees: value('worktrees'),
      inbox: value('inbox'),
      workers: value('workers'),
      automations: value('automations'),
      automationRuns: value('automationRuns'),
      chats: perBot('chats'),
      work: perBot('work'),
      items: perBot('items'),
      sources: [...cache].map(([key, entry]) => ({
        key, at: entry.at ?? null, error: entry.error ?? null,
      })),
      ...absent(names),
    };
  }

  return { pull, idle, raw };
}
