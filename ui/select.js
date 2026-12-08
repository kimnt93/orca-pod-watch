// Which nodes and lines the flow views show. No DOM here, so it is tested directly.
const HOUR = 3600 * 1000;
const LIVE = new Set(['working', 'waiting', 'idle']);
const RANK = { working: 0, waiting: 1, idle: 2, unknown: 3 };

export const rankBots = (bots) => [...bots].sort(
  (a, b) => RANK[a.state] - RANK[b.state] || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0),
);

// What to show instead of a figure whose reads have not all answered: '…' while reading, '?' when
// a read failed with nothing to fall back on, null when the figure is complete.
export function unknown(data, needs, bot = null) {
  const lacks = (keys = []) => keys.some((key) => {
    const [group, name] = key.split(/:(.*)/s);
    return needs.includes(group) && (!bot || !name || name === bot);
  });
  if (lacks(data.pending)) return '…';
  return lacks(data.missing) ? '?' : null;
}

export function selectGraph(data, scope, focus = null, now = Date.now()) {
  const window = scope === 'live' ? HOUR : 24 * HOUR;
  const mine = (node) => !focus || node.botId === focus;
  const workers = data.workers.filter((w) => mine(w) && (LIVE.has(w.state) || now - w.at < window));
  const busyTrees = new Set(workers.map((w) => w.worktreeId));
  const sessions = data.sessions.filter((x) => mine(x) && !x.own && x.botId
    && (x.state === 'working' || x.state === 'waiting') && !busyTrees.has(x.worktreeId));
  const linked = new Set(workers.map((w) => w.itemId).filter(Boolean));
  const items = data.items.filter((i) => linked.has(i.id) || (mine(i)
    && ((i.open && (focus || i.status !== 'planned'))
      || (scope === 'day' && now - i.updatedAt < window))));

  const handoffWindow = scope === 'live' ? 24 * HOUR : 7 * 24 * HOUR;
  const handoffs = data.edges.filter((e) => e.kind === 'handoff'
    && (!focus || e.from === focus || e.to === focus)
    && now - (e.lastAt ?? 0) < handoffWindow);
  const partners = new Set([focus, ...handoffs.flatMap((e) => [e.from, e.to])]);
  const bots = rankBots(data.bots).filter((b) => !focus || partners.has(b.id));

  const columns = {
    bot: bots.map((b) => ({
      id: b.id, kind: 'bot', title: b.name, state: b.state, inferred: b.inferred, harness: b.harness,
      lastAt: b.lastActivityAt, other: Boolean(focus) && b.id !== focus,
      sub: `${b.inferred ? '≈ ' : ''}${b.state}`,
    })),
    work: [
      ...workers.map((w) => ({
        id: w.id, kind: 'worker', title: w.title, state: w.state, harness: w.harness,
        sub: `${w.state} · ${w.agent ?? 'worker'}`,
      })),
      ...sessions.map((x) => ({
        id: x.id, kind: 'session', title: x.title, state: x.state, harness: x.agent,
        sub: `${x.state} · session`,
      })),
    ],
    item: items.map((i) => ({
      id: i.id, kind: 'item', title: i.title, state: i.status,
      sub: `${i.number ? `#${i.number} · ` : ''}${i.status.replace('_', ' ')}`,
    })),
    pr: [],
  };

  const present = new Set([...columns.bot, ...columns.work, ...columns.item].map((n) => n.id));
  const prs = new Map(data.prs.map((p) => [p.id, p]));
  const tracked = new Set(data.edges.filter((e) => e.kind === 'tracks' && present.has(e.from))
    .map((e) => e.to));
  const itemPr = new Set(data.edges.filter((e) => e.kind === 'pr' && present.has(e.from)
    && e.from.startsWith('item:')).map((e) => e.to));
  const edges = [
    ...handoffs.filter((e) => present.has(e.from) && present.has(e.to)),
    ...data.edges.filter((e) => {
      if (e.kind === 'handoff') return false;
      if (!present.has(e.from) || !(present.has(e.to) || prs.has(e.to))) return false;
      // A partner bot is shown for its mail only.
      if (focus && e.from.startsWith('bot:') && e.from !== focus) return false;
      if (e.kind === 'item') return !tracked.has(e.to);
      // A worker's PR already shown through its item needs no second line.
      if (e.kind === 'pr' && e.from.startsWith('worker:')) return !itemPr.has(e.to);
      return true;
    }),
  ];
  columns.pr = [...new Set(edges.map((e) => e.to))].filter((id) => prs.has(id)).map((id) => {
    const pr = prs.get(id);
    return {
      id, kind: 'pr', title: pr.ref.slice(pr.ref.indexOf('/') + 1), full: pr.ref, state: pr.state,
      sub: `${pr.state}${pr.checks && pr.checks !== 'none' ? ` · checks ${pr.checks}` : ''}`,
    };
  });
  return { columns, edges };
}

// Chains through workers come first, then what hangs off a bot alone; within each group a node
// follows the rows of its sources, which keeps lines from crossing.
export function order(columns, edges) {
  const row = new Map(columns.bot.map((node, i) => [node.id, i]));
  const chain = new Set(columns.work.map((node) => node.id));
  for (const key of ['work', 'item', 'pr']) {
    const weight = (node) => {
      const incoming = edges.filter((e) => e.to === node.id && row.has(e.from));
      const through = incoming.filter((e) => chain.has(e.from));
      if (through.length) chain.add(node.id);
      const from = (through.length ? through : incoming).map((e) => row.get(e.from));
      const mean = from.length ? from.reduce((a, b) => a + b, 0) / from.length : 1000;
      return through.length || key === 'work' ? mean : 10000 + mean;
    };
    const weights = new Map(columns[key].map((node) => [node.id, weight(node)]));
    columns[key].sort((a, b) => weights.get(a.id) - weights.get(b.id));
    columns[key].forEach((node, i) => row.set(node.id, i));
  }
}
