// What both front ends ask for. The plugin worker and the standalone server share it.
import { createAvatars } from './avatars.js';
import { createCollector } from './collector.js';
import { buildSnapshot } from './model.js';
import { createOrcaClient, findOrca } from './orca.js';
import { createUsage, projectKey } from './usage.js';

const USAGE_EVERY = 60_000;
// A plugin worker may answer with at most 1 MiB.
const MAX_SNAPSHOT = 900_000;

const add = (a, b) => (a
  ? Object.fromEntries(Object.keys(a).map((key) => [key, a[key] + b[key]]))
  : b);

export function usageView(totals, worktrees) {
  const bots = {};
  const trees = {};
  const claimed = new Set();
  for (const tree of worktrees) {
    const key = projectKey(tree.path);
    const sum = totals.projects.get(key);
    if (!sum) continue;
    trees[tree.id] = sum;
    // Two paths can share one folder name; it is counted for a bot once.
    if (tree.botId && !claimed.has(key)) bots[tree.botId] = add(bots[tree.botId], sum);
    claimed.add(key);
  }
  return { scanned: totals.scanned, since: totals.since, all: totals.all, bots, worktrees: trees };
}

export function fit(snapshot, max = MAX_SNAPSHOT) {
  let out = snapshot;
  while (out.events.length > 50 && Buffer.byteLength(JSON.stringify(out)) > max) {
    out = {
      ...out,
      events: out.events.slice(0, Math.floor(out.events.length * 0.7)),
      warnings: [...snapshot.warnings, 'history shortened to fit one answer'],
    };
  }
  return out;
}

export function createService({ client, collector, usage, avatars } = {}) {
  const orca = client ?? createOrcaClient({
    bin: findOrca(),
    timeoutMs: Number(process.env.ORCA_MONITOR_TIMEOUT_MS ?? 20_000),
  });
  const reads = collector ?? createCollector({
    client: orca, ttlScale: Number(process.env.ORCA_MONITOR_TTL_SCALE ?? 1),
  });
  const tokens = usage ?? createUsage({ root: process.env.ORCA_MONITOR_CLAUDE_DIR || undefined });
  const faces = avatars ?? createAvatars({ dir: process.env.ORCA_MONITOR_BOTS_DIR || undefined });
  let model = null;
  let built = '';
  let scannedAt = -Infinity;
  let usageRevision = 0;
  let drawn = '';
  let revision = 0;
  // A restarted worker must not look unchanged to a page that kept its last revision.
  const epoch = Date.now().toString(36);

  function refreshUsage() {
    if (Date.now() - scannedAt < USAGE_EVERY) return;
    scannedAt = Date.now();
    tokens.scan().then(() => { usageRevision += 1; }, () => {});
  }

  // Returns the current picture and starts whatever reads are due; it never waits for them.
  function current() {
    const version = `${reads.pull()}.${usageRevision}`;
    refreshUsage();
    if (version !== built || !model) {
      const next = buildSnapshot(reads.raw());
      const snapshot = fit({
        ...next.snapshot,
        usage: usageView(tokens.totals(), next.paths),
      });
      // Source read times move on every poll; only a change in what is drawn is a new revision.
      const { sources, ...rest } = snapshot;
      const now = JSON.stringify([
        { ...rest, usage: { ...rest.usage, since: 0 } }, sources.map((s) => s.error?.code ?? null),
      ]);
      if (now !== drawn) revision += 1;
      drawn = now;
      model = { ...next, snapshot };
      built = version;
    }
    return { revision: `${epoch}.${revision}`, snapshot: model.snapshot };
  }

  return {
    current,
    detail: (id) => model?.details.get(id) ?? null,
    avatars: () => faces(),
    idle: () => reads.idle(),
    close: () => {
      reads.idle();
      orca.close?.();
    },
    async open(id) {
      const target = model?.targets.get(id);
      if (!target) return { ok: false, reason: 'nothing to open for this node' };
      const result = await orca.open(target.kind, target);
      return {
        ok: true,
        kind: target.kind,
        focused: result?.focused ?? null,
        noWindow: result?.hostWindow === 'none',
      };
    },
  };
}
