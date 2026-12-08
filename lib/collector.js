import { LIMITS, isSafeName } from './commands.js';

export const TTL = Object.freeze({
  worktrees: 10_000,
  inbox: 20_000,
  workers: 60_000,
  bots: 60_000,
  botActive: 90_000,
  botIdle: 300_000,
  automations: 120_000,
});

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

// Runs orca reads on a schedule, only while somebody is subscribed. Memory cache only.
export function createCollector({ client, ttlScale = 1, concurrency = 2, tickMs = 1_000 }) {
  const cache = new Map();
  const queue = [];
  const busy = new Set();
  const listeners = new Set();
  let active = 0;
  let ticker = null;
  let publishTimer = null;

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

  function publishSoon() {
    if (publishTimer || listeners.size === 0) return;
    publishTimer = setTimeout(() => {
      publishTimer = null;
      listeners.forEach((listener) => listener());
    }, 250);
  }

  function pump() {
    while (listeners.size > 0 && active < concurrency && queue.length > 0) {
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
          publishSoon();
          schedule();
        });
    }
  }

  function schedule() {
    if (listeners.size === 0) return;
    const now = Date.now();
    for (const job of jobs()) {
      const [key, ttl] = job;
      const tried = cache.get(key)?.tried;
      if (busy.has(key) || (tried !== undefined && now - tried < ttl * ttlScale)) continue;
      busy.add(key);
      queue.push(job);
    }
    pump();
  }

  function stop() {
    clearInterval(ticker);
    clearTimeout(publishTimer);
    ticker = null;
    publishTimer = null;
    queue.splice(0).forEach(([key]) => busy.delete(key));
  }

  function subscribe(listener) {
    listeners.add(listener);
    if (!ticker) ticker = setInterval(schedule, tickMs);
    schedule();
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) stop();
    };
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
      pending: busy.size,
    };
  }

  return { subscribe, raw, stop };
}
