// Pure mapping from raw orca results to what the page draws.
// An edge or state the CLI does not report directly carries `inferred: true` and a `why`.
import { LIMITS, isSafeName } from './commands.js';

const WEEK = 7 * 24 * 3600 * 1000;
const RECENT_MAIL = 10 * 60 * 1000;
const TEXT_CAP = 4000;
const OPEN_ITEM = new Set(['needs_you', 'in_progress', 'waiting', 'planned']);
const CAPS = { workers: 150, items: 200, events: 700 };

const list = (value) => (Array.isArray(value) ? value : []);
const text = (value, cap = TEXT_CAP) => {
  if (typeof value !== 'string' || value === '') return null;
  return value.length > cap ? `${value.slice(0, cap)}…` : value;
};
const label = (value, fallback = 'untitled') => text(value, 140) ?? fallback;

export function parseTime(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : at;
}

export function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function prKey({ url, ref, number }, repo) {
  const fromUrl = /^https:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url ?? '');
  if (fromUrl) return `${fromUrl[1]}#${fromUrl[2]}`.toLowerCase();
  const fromRef = /^(?:pr:)?([^/\s]+\/[^#\s]+#\d+)$/.exec(ref ?? '');
  if (fromRef) return fromRef[1].toLowerCase();
  return number && repo ? `${repo}#${number}`.toLowerCase() : null;
}

function sessionState(state) {
  if (state === 'working') return 'working';
  if (state === 'blocked' || state === 'waiting') return 'waiting';
  return state === 'done' ? 'idle' : 'unknown';
}

export function workerState(row) {
  const view = row.projection ?? {};
  const outcome = view.outcome ?? row.workerState;
  if (['succeeded', 'failed', 'stopped'].includes(outcome)) return outcome;
  if (view.liveness?.verdict !== 'live') return 'unknown';
  if (view.attention?.requiresAction) return 'waiting';
  const activity = view.stage?.activity;
  if (activity === 'working') return 'working';
  return activity === 'blocked' || activity === 'waiting' ? 'waiting' : 'idle';
}

const LINK_STATE = {
  completed: 'succeeded', working: 'working', failed: 'failed', stopped: 'stopped',
};

export function deriveBotState({ known, paused, own, items, workers }) {
  const say = (state, basis, inferred = false) => ({ state, basis, inferred, paused });
  if (!known) return say('unknown', 'worktree ps has not answered yet', true);
  const busy = own.filter((s) => s.state === 'working').length;
  if (busy) return say('working', `${busy} of its own sessions report working`);
  if (own.some((s) => s.state === 'waiting')) {
    return say('waiting', 'one of its own sessions reports it needs a person');
  }
  const asking = items.filter((i) => i.status === 'needs_you').length;
  if (asking) return say('waiting', `${asking} item(s) marked Needs you`);
  const running = workers.filter((w) => w.state === 'working').length;
  if (running) {
    return say('waiting', `own sessions are idle while ${running} of its workers run`, true);
  }
  if (items.some((i) => i.status === 'waiting')) {
    return say('waiting', 'own sessions are idle and an item is marked Waiting', true);
  }
  return own.length
    ? say('idle', 'its open sessions are at the prompt')
    : say('idle', 'no open session listed; a sleeping agent may be left out', true);
}

export function buildSnapshot(raw, now = Date.now()) {
  const details = new Map();
  // What a click on a node may open. Kept here, so the page only ever names a node.
  const targets = new Map();
  const paths = [];
  const edges = new Map();
  const events = [];

  function edge(from, to, kind, { inferred = false, why, active = false, at = null } = {}) {
    const id = `${kind}|${from}|${to}`;
    const found = edges.get(id);
    if (!found) {
      edges.set(id, { id, from, to, kind, inferred, why, active, count: 1, lastAt: at });
      return;
    }
    found.count += 1;
    found.active ||= active;
    found.lastAt = Math.max(found.lastAt ?? 0, at ?? 0) || null;
    // One reported record is enough to make the relation a fact.
    if (!inferred && found.inferred) Object.assign(found, { inferred, why });
  }

  const bots = new Map();
  const botByName = new Map();
  for (const b of list(raw.bots?.bots)) {
    const bot = {
      id: `bot:${b.id}`,
      name: label(b.name),
      specialty: text(b.specialty, 220),
      harness: b.agent ?? null,
      paused: Boolean(b.paused),
      chatCount: b.chats?.count ?? null,
      lastActivityAt: null,
    };
    bots.set(bot.id, bot);
    botByName.set(b.name, bot);
  }

  const chatOwner = new Map();
  for (const [name, bot] of botByName) {
    bot.rawName = name;
    bot.chats = [];
    for (const chat of list(raw.chats?.[name]?.chats)) {
      chatOwner.set(chat.id, { bot, chat });
      bot.chats.push(chat);
      bot.lastActivityAt = Math.max(bot.lastActivityAt ?? 0, chat.lastActivityAt ?? 0) || null;
    }
    bot.chats.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
  }

  // `bot chats open` refuses closed chats.
  function chatTarget(chatId) {
    const owner = chatOwner.get(chatId);
    if (!owner || owner.chat.closed || !isSafeName(owner.bot.rawName)) return null;
    return { kind: 'chat', chatId, name: owner.bot.rawName };
  }
  const workspaces = new Map();
  const aim = (id, target) => {
    if (target) targets.set(id, target);
  };

  const prs = new Map();
  function addPr(source, repo, extra = {}) {
    const key = prKey(source, repo);
    if (!key) return null;
    const id = `pr:${key}`;
    const pr = prs.get(id) ?? {
      id, ref: key, number: Number(key.split('#')[1]), url: null,
      title: null, state: 'unknown', checks: null,
    };
    pr.url ??= safeUrl(source.url);
    pr.title ??= text(source.title ?? extra.title, 140);
    const state = String(source.state ?? '').toLowerCase();
    if (pr.state === 'unknown' && state) pr.state = state;
    pr.checks ??= text(source.checks ?? source.checksStatus, 30);
    prs.set(id, pr);
    return pr;
  }

  const worktrees = new Map();
  const sessions = new Map();
  for (const w of list(raw.worktrees?.worktrees)) {
    const bot = botByName.get(w.bot);
    const pr = w.linkedPR ? addPr(w.linkedPR, w.repo) : null;
    const tree = {
      id: `wt:${w.worktreeId}`,
      name: label(w.displayName),
      repo: w.repo ?? null,
      branch: w.branch ?? null,
      botId: bot?.id ?? null,
      home: Boolean(w.botHome),
      status: w.sidebarStatus ?? w.status ?? 'unknown',
      parentId: w.parentWorktreeId ? `wt:${w.parentWorktreeId}` : null,
      prId: pr?.id ?? null,
      lastActivityAt: w.lastActivityAt ?? null,
    };
    worktrees.set(w.worktreeId, tree);
    if (w.path) paths.push({ id: tree.id, path: w.path, botId: tree.botId });
    // Folder workspaces cannot be activated from the CLI.
    if (w.workspaceKind !== 'folder-workspace') {
      workspaces.set(tree.id, { kind: 'workspace', worktreeId: w.worktreeId });
    }
    for (const a of list(w.agents)) {
      const sid = a.orcaSessionId ?? null;
      const owner = chatOwner.get(sid);
      const botId = owner?.bot.id ?? tree.botId;
      const session = {
        id: `session:${sid ?? a.paneKey}`,
        title: label(owner?.chat.title ?? a.conversationName ?? a.displayName,
          `${a.agentType ?? 'agent'} session`),
        agent: a.agentType ?? null,
        state: sessionState(a.state),
        botId,
        own: Boolean(owner) || tree.home,
        worktreeId: tree.id,
        updatedAt: a.updatedAt ?? null,
        since: a.stateStartedAt ?? null,
        subtasks: list(a.children).filter((c) => c.state === 'working').length,
      };
      sessions.set(sid ?? a.paneKey, session);
      aim(session.id, chatTarget(sid) ?? workspaces.get(tree.id));
      details.set(session.id, {
        kind: 'session',
        title: session.title,
        status: session.state,
        lastAsk: text(a.prompt),
        lastAnswer: text(a.lastAssistantMessage),
        fields: [
          ['Agent', session.agent],
          ['Bot', botId ? bots.get(botId)?.name : null],
          ['Worktree', tree.name],
          ['Repository', tree.repo],
          ['Branch', tree.branch],
          ['Running tool', a.toolName],
        ],
        prIds: pr ? [pr.id] : [],
        notes: ['Orca cuts the last ask to about 200 characters.'],
      });
    }
  }

  const items = new Map();
  const dispatchLinks = new Map();
  for (const [name, bot] of botByName) {
    for (const i of list(raw.items?.[name]?.rows)) {
      const id = `item:${i.uid}`;
      const links = list(i.links);
      const item = {
        id,
        botId: bot.id,
        number: i.number ?? null,
        title: label(i.title),
        status: i.status ?? 'unknown',
        updatedAt: i.updatedAt ?? i.lastActivityAt ?? null,
        createdAt: i.createdAt ?? null,
        closedAt: i.closedAt ?? null,
        prIds: [],
        workerIds: [],
      };
      let report = null;
      for (const link of links) {
        if (link.kind === 'pr') {
          const pr = addPr({ ...link.pr, ref: link.pr?.ref ?? link.ref });
          if (pr) item.prIds.push(pr.id);
        } else if (link.kind === 'dispatch') {
          const pr = link.pr ? addPr(link.pr) : null;
          dispatchLinks.set(link.ref, { link, item, bot, prId: pr?.id ?? null });
          item.workerIds.push(`worker:${link.ref}`);
          if (pr) item.prIds.push(pr.id);
          if (link.report && (link.settledAt ?? 0) >= (report?.at ?? 0)) {
            report = { at: link.settledAt ?? 0, ...link.report };
          }
        }
      }
      item.prIds = [...new Set(item.prIds)];
      items.set(id, item);
      aim(id, chatTarget(i.chat?.id));
      details.set(id, {
        kind: 'item',
        title: item.title,
        status: item.status,
        lastAsk: text([i.description, i.doneMeans && `Done means: ${i.doneMeans}`]
          .filter(Boolean).join('\n\n')),
        askLabel: 'Description',
        lastAnswer: text([report?.subject, report?.body].filter(Boolean).join('\n\n')),
        answerLabel: 'Latest worker report',
        fields: [
          ['Bot', bot.name],
          ['Item', i.number ? `#${i.number}` : null],
          ['Chat', i.chat?.title],
          ['Waiting on', i.wait?.text],
          ['Close note', i.closeNote],
        ],
        prIds: item.prIds,
        notes: [],
      });
    }
  }

  const workClaims = new Map();
  for (const [name, bot] of botByName) {
    for (const work of list(raw.work?.[name]?.items)) {
      if (!work.dispatchId) continue;
      const pr = work.pr ? addPr(work.pr) : null;
      workClaims.set(work.dispatchId, { work, bot, prId: pr?.id ?? null });
    }
  }

  const workers = new Map();
  const workerByHandle = new Map();
  const rows = new Map(list(raw.workers?.rows).map((row) => [row.dispatchId, row]));
  const dispatchIds = new Set([...rows.keys(), ...workClaims.keys()]);
  for (const [dispatchId, { link }] of dispatchLinks) {
    if (link.state === 'working') dispatchIds.add(dispatchId);
  }
  for (const dispatchId of dispatchIds) {
    const row = rows.get(dispatchId);
    const claim = workClaims.get(dispatchId);
    const linked = dispatchLinks.get(dispatchId);
    const treeId = row?.resource?.worktreeId ?? row?.projection?.workspace?.id
      ?? claim?.work.workspace;
    const tree = worktrees.get(treeId);
    const reportedBot = claim?.bot ?? linked?.bot;
    const botId = reportedBot?.id ?? tree?.botId ?? null;
    const provider = row?.projection?.provider;
    const worker = {
      id: `worker:${dispatchId}`,
      botId,
      botInferred: !reportedBot && Boolean(botId),
      title: label(claim?.work.title ?? linked?.link.title ?? tree?.name, 'worker'),
      state: row
        ? workerState(row)
        : LINK_STATE[linked?.link.state]
          ?? (claim?.work.state === 'completed' ? 'succeeded' : claim?.work.state ?? 'unknown'),
      harness: provider?.id ?? claim?.work.agent ?? null,
      agent: provider?.model ?? provider?.id ?? claim?.work.agent ?? null,
      worktreeId: tree?.id ?? null,
      runId: row?.runId ?? null,
      startedAt: linked?.link.startedAt ?? claim?.work.startedAt ?? null,
      settledAt: linked?.link.settledAt ?? null,
      observedAt: row?.projection?.liveness?.observedAt ?? null,
      itemId: linked?.item.id ?? null,
    };
    workers.set(dispatchId, worker);
    aim(worker.id, workspaces.get(worker.worktreeId));
    if (row?.agentTerminalHandle) workerByHandle.set(row.agentTerminalHandle, worker);

    if (botId) {
      edge(botId, worker.id, 'owns', {
        inferred: worker.botInferred,
        why: worker.botInferred
          ? 'the worker runs in a worktree listed under this bot; no record says it started it'
          : 'listed in the bot’s work or items',
        active: worker.state === 'working',
      });
    }
    if (linked) {
      edge(worker.id, linked.item.id, 'tracks', {
        why: 'the item links this worker', active: worker.state === 'working',
      });
    }
    const direct = linked?.prId ?? claim?.prId;
    if (direct) edge(worker.id, direct, 'pr', { why: 'Orca records this PR for the worker' });
    if (tree?.prId && tree.prId !== direct) {
      edge(worker.id, tree.prId, 'pr', {
        inferred: true, why: 'the PR is linked to the worktree the worker runs in',
      });
    }

    const report = text([linked?.link.report?.subject, linked?.link.report?.body]
      .filter(Boolean).join('\n\n'));
    // worker-list names no session, so a live worker's chat text is matched by worktree.
    const inTree = ['working', 'waiting', 'idle'].includes(worker.state) && tree
      ? [...sessions.values()].filter((s) => s.worktreeId === tree.id && !s.own)
      : [];
    const guess = inTree.length === 1 ? details.get(inTree[0].id) : null;
    details.set(worker.id, {
      kind: 'worker',
      title: worker.title,
      status: worker.state,
      lastAsk: guess?.lastAsk ?? null,
      askLabel: guess ? 'Last ask ≈ inferred' : 'Last ask',
      lastAnswer: report ?? guess?.lastAnswer ?? null,
      answerLabel: report ? 'Final report' : guess ? 'Last answer ≈ inferred' : 'Last answer',
      fields: [
        ['Bot', botId ? `${bots.get(botId)?.name}${worker.botInferred ? ' (inferred)' : ''}` : null],
        ['Agent', worker.agent],
        ['Dispatch', dispatchId],
        ['Task', row?.taskId],
        ['Terminal', row?.terminalState],
        ['Worktree', tree?.name],
        ['Branch', tree?.branch],
      ],
      prIds: [...new Set([direct, tree?.prId].filter(Boolean))],
      notes: [
        guess
          ? 'Ask and answer are from the only session in this worker’s worktree; Orca does not say it is this worker.'
          : 'worker-list does not give a worker’s task text, last ask or chat session.',
        ...(row ? [] : ['Older than the loaded worker-list pages; state comes from the item or work record.']),
      ],
    });
  }

  for (const item of items.values()) {
    for (const prId of item.prIds) edge(item.id, prId, 'pr', { why: 'the item links this PR' });
    edge(item.botId, item.id, 'item', { why: 'the bot owns this item' });
  }

  for (const session of sessions.values()) {
    if (!session.botId || session.own) continue;
    edge(session.botId, session.id, 'workspace', {
      why: 'the session’s worktree is listed under this bot',
      active: session.state === 'working',
    });
  }

  // A Run mailbox names no bot; its coordinator is guessed from who owns the Run's workers.
  const runBots = new Map();
  for (const worker of workers.values()) {
    if (!worker.runId || !worker.botId || worker.botInferred) continue;
    const set = runBots.get(worker.runId) ?? new Set();
    runBots.set(worker.runId, set.add(worker.botId));
  }

  function party(address) {
    const value = String(address ?? '');
    if (value.startsWith('orca_session_id:')) {
      const sid = value.slice('orca_session_id:'.length);
      const owner = chatOwner.get(sid);
      if (owner) return { node: owner.bot.id, botId: owner.bot.id, name: owner.bot.name };
      const session = sessions.get(sid);
      return session
        ? { node: session.id, botId: session.botId, name: session.title }
        : { name: 'a session' };
    }
    if (value.startsWith('run:')) {
      const set = runBots.get(value.slice(4));
      if (set?.size !== 1) return { name: 'a Run coordinator' };
      const [botId] = set;
      return { node: botId, botId, name: `${bots.get(botId).name} (inferred)`, inferred: true };
    }
    const worker = workerByHandle.get(value) ?? workers.get(value.replace(/^dispatch:/, ''));
    if (worker) return { node: worker.id, botId: worker.botId, name: worker.title };
    return { name: value === 'orca:items' ? 'Orca items' : 'a worker' };
  }

  for (const m of list(raw.inbox?.messages)) {
    const at = parseTime(m.created_at);
    const from = party(m.from_handle ?? m.from);
    const to = party(m.to_handle ?? m.to);
    const id = `mail:${m.id}`;
    const botToBot = from.node?.startsWith('bot:') && to.node?.startsWith('bot:')
      && from.node !== to.node;
    if (botToBot) {
      const inferred = Boolean(from.inferred || to.inferred);
      edge(from.node, to.node, 'handoff', {
        inferred,
        why: inferred ? 'one side is a Run mailbox matched to a bot' : 'mail between the two bots’ chats',
        active: at !== null && now - at < RECENT_MAIL,
        at,
      });
    }
    if (at === null) continue;
    events.push({
      id,
      at,
      kind: m.type ?? 'mail',
      botId: from.botId ?? to.botId ?? null,
      title: label(m.subject),
      nodeId: id,
    });
    details.set(id, {
      kind: 'message',
      title: label(m.subject),
      status: m.type ?? 'mail',
      lastAsk: null,
      lastAnswer: text(m.body),
      answerLabel: 'Message',
      fields: [['From', from.name], ['To', to.name]],
      prIds: [],
      notes: [],
    });
  }

  const automations = [];
  const automationBot = new Map();
  const usage = new Map(list(raw.automations?.items).map((i) => [i.automationId, i.usageSummary]));
  for (const a of list(raw.automations?.automations)) {
    const botId = bots.has(`bot:${a.bot?.botId}`) ? `bot:${a.bot.botId}` : null;
    automationBot.set(a.id, { botId, name: a.name });
    const row = {
      id: `auto:${a.id}`,
      botId,
      name: label(a.name),
      enabled: Boolean(a.enabled),
      nextRunAt: a.enabled ? a.nextRunAt ?? null : null,
      lastRunAt: a.lastRunAt ?? null,
      lastStatus: usage.get(a.id)?.lastRunStatus ?? null,
    };
    automations.push(row);
    details.set(row.id, {
      kind: 'automation',
      title: row.name,
      status: row.enabled ? 'enabled' : 'disabled',
      lastAsk: text(a.prompt),
      askLabel: 'Prompt',
      lastAnswer: null,
      fields: [
        ['Bot', botId ? bots.get(botId).name : null],
        ['Schedule', a.rrule ?? 'once'],
        ['Time zone', a.timezone],
        ['Last status', row.lastStatus],
      ],
      prIds: [],
      notes: [],
    });
  }
  for (const run of list(raw.automationRuns?.runs)) {
    const at = run.startedAt ?? run.scheduledFor;
    if (!at) continue;
    const owner = automationBot.get(run.automationId);
    const id = `run:${run.id}`;
    events.push({
      id, at, kind: 'automation', botId: owner?.botId ?? null,
      title: label(run.title ?? owner?.name), status: run.status, nodeId: id,
    });
    details.set(id, {
      kind: 'automation run',
      title: label(run.title ?? owner?.name),
      status: run.status ?? 'unknown',
      lastAsk: null,
      lastAnswer: text(run.outputSnapshot?.content),
      answerLabel: 'Output',
      fields: [['Automation', owner?.name], ['Trigger', run.trigger]],
      prIds: [],
      notes: [],
    });
  }

  for (const [dispatchId, { link, item, bot }] of dispatchLinks) {
    if (!link.startedAt) continue;
    const id = `worker:${dispatchId}`;
    events.push({
      id,
      at: link.startedAt,
      end: link.settledAt ?? null,
      kind: 'worker',
      status: workers.get(dispatchId)?.state ?? LINK_STATE[link.state] ?? 'unknown',
      botId: bot.id,
      title: label(link.title ?? item.title),
      nodeId: id,
    });
    if (!details.has(id)) {
      details.set(id, {
        kind: 'worker',
        title: label(link.title ?? item.title),
        status: LINK_STATE[link.state] ?? link.state ?? 'unknown',
        lastAsk: null,
        lastAnswer: text([link.report?.subject, link.report?.body].filter(Boolean).join('\n\n')),
        answerLabel: 'Final report',
        fields: [['Bot', bot.name], ['Item', item.title], ['Dispatch', dispatchId]],
        prIds: item.prIds,
        notes: ['Known only from the item that links it.'],
      });
    }
  }
  for (const item of items.values()) {
    const base = { botId: item.botId, title: item.title, nodeId: item.id };
    if (item.createdAt) {
      events.push({ ...base, id: `${item.id}:open`, at: item.createdAt, kind: 'item-opened' });
    }
    if (item.closedAt) {
      events.push({
        ...base, id: `${item.id}:closed`, at: item.closedAt, kind: 'item-closed', status: item.status,
      });
    }
  }

  const known = raw.worktrees !== undefined;
  const botRows = [...bots.values()].map(({ chats = [], rawName, ...bot }) => {
    const mine = [...sessions.values()].filter((s) => s.botId === bot.id);
    const own = mine.filter((s) => s.own);
    const myItems = [...items.values()].filter((i) => i.botId === bot.id);
    const myWorkers = [...workers.values()].filter((w) => w.botId === bot.id && !w.botInferred);
    const trees = [...worktrees.values()].filter((t) => t.botId === bot.id);
    const status = deriveBotState({
      known, paused: bot.paused, own, items: myItems, workers: myWorkers,
    });
    const chat = chats[0];
    const openable = chats.find((c) => c.home && !c.closed) ?? chats.find((c) => !c.closed);
    aim(bot.id, openable && chatTarget(openable.id));
    const live = chat && sessions.get(chat.id);
    const liveDetail = live && details.get(live.id);
    details.set(bot.id, {
      kind: 'bot',
      title: bot.name,
      status: status.state,
      inferred: status.inferred,
      lastAsk: text(liveDetail?.lastAsk ?? chat?.lastAsked),
      lastAnswer: text(liveDetail?.lastAnswer ?? chat?.lastSaid),
      fields: [
        ['State comes from', status.basis],
        ['Role', bot.specialty],
        ['Harness', bot.harness],
        ['Latest chat', chat?.title],
        ['Paused', bot.paused ? 'yes' : null],
      ],
      prIds: [...new Set(myItems.filter((i) => OPEN_ITEM.has(i.status)).flatMap((i) => i.prIds))],
      related: [
        ...mine.map((s) => ({ id: s.id, label: s.title, state: s.state })),
        ...myWorkers.filter((w) => w.state === 'working' || w.state === 'waiting')
          .map((w) => ({ id: w.id, label: w.title, state: w.state })),
        ...myItems.filter((i) => OPEN_ITEM.has(i.status))
          .map((i) => ({ id: i.id, label: i.title, state: i.status })),
      ],
      worktrees: trees.map((t) => `${t.repo ?? ''} · ${t.name}`),
      notes: chat ? ['Orca cuts a chat’s last ask and answer to about 200 characters.'] : [],
    });
    return {
      ...bot,
      ...status,
      open: targets.get(bot.id)?.kind ?? null,
      counts: {
        sessions: mine.length,
        workingSessions: mine.filter((s) => s.state === 'working').length,
        workers: myWorkers.filter((w) => w.state === 'working').length,
        openItems: myItems.filter((i) => OPEN_ITEM.has(i.status)).length,
        worktrees: trees.length,
      },
    };
  });

  const shownWorkers = [...workers.values()]
    .map((w) => ({ ...w, at: w.settledAt ?? w.observedAt ?? w.startedAt ?? 0 }))
    .sort((a, b) => Number(b.state === 'working') - Number(a.state === 'working') || b.at - a.at)
    .slice(0, CAPS.workers);
  const shownItems = [...items.values()]
    .filter((i) => OPEN_ITEM.has(i.status) || now - (i.updatedAt ?? 0) < WEEK)
    .sort((a, b) => Number(OPEN_ITEM.has(b.status)) - Number(OPEN_ITEM.has(a.status))
      || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, CAPS.items)
    .map((i) => ({ ...i, open: OPEN_ITEM.has(i.status) }));

  const nodeIds = new Set([
    ...bots.keys(),
    ...shownWorkers.map((w) => w.id),
    ...shownItems.map((i) => i.id),
    ...[...sessions.values()].map((s) => s.id),
  ]);
  const shownEdges = [...edges.values()].filter(
    (e) => nodeIds.has(e.from) && (nodeIds.has(e.to) || prs.has(e.to)),
  );
  const usedPrs = new Set([
    ...shownEdges.filter((e) => prs.has(e.to)).map((e) => e.to),
    ...[...worktrees.values()].map((t) => t.prId),
    // The open count must not depend on which items are still recent enough to draw.
    ...[...prs.values()].filter((p) => p.state === 'open').map((p) => p.id),
  ]);

  for (const pr of prs.values()) {
    details.set(pr.id, {
      kind: 'pull request',
      title: pr.title ?? pr.ref,
      status: pr.state,
      lastAsk: null,
      lastAnswer: null,
      fields: [['PR', pr.ref], ['Checks', pr.checks]],
      prIds: [pr.id],
      notes: [
        'PR state is what Orca last recorded, not a fresh look at the code host.',
        ...(pr.url ? [] : ['Orca recorded no URL for this pull request.']),
      ],
    });
  }
  for (const [id, detail] of details) {
    detail.open = targets.get(id)?.kind ?? null;
    detail.prs = detail.prIds.map((id) => prs.get(id)).filter(Boolean);
    detail.fields = detail.fields
      .filter(([, value]) => value !== null && value !== undefined && value !== '')
      .map(([name, value]) => [name, text(String(value), 600)]);
    delete detail.prIds;
  }

  return {
    snapshot: {
      loading: raw.bots === undefined || raw.worktrees === undefined,
      bots: botRows,
      sessions: [...sessions.values()],
      worktrees: [...worktrees.values()],
      workers: shownWorkers,
      items: shownItems,
      prs: [...prs.values()].filter((p) => usedPrs.has(p.id)),
      automations,
      edges: shownEdges,
      events: events
        .filter((e) => now - (e.end ?? e.at) < WEEK)
        .sort((a, b) => b.at - a.at)
        .slice(0, CAPS.events),
      warnings: warnings(raw),
      pending: list(raw.pending),
      missing: list(raw.missing),
      sources: list(raw.sources),
    },
    details,
    targets,
    paths,
  };
}

function warnings(raw) {
  const out = [];
  const trees = raw.worktrees;
  if (trees?.truncated) {
    out.push(`worktree ps: showing ${trees.worktrees.length} of ${trees.totalCount} worktrees`);
  }
  if (list(trees?.hostScope?.omittedHostIds).length) {
    out.push(`worktree ps: ${trees.hostScope.omittedHostIds.length} host(s) not covered`);
  }
  if (raw.workers?.truncated) {
    out.push(`worker-list: newest ${raw.workers.rows.length} of ${raw.workers.total ?? 'more'} dispatches`);
  }
  if (list(raw.inbox?.messages).length >= LIMITS.inbox) {
    out.push(`inbox: newest ${LIMITS.inbox} messages only`);
  }
  if (raw.automationRuns?.nextCursor) {
    out.push(`automations runs: newest ${LIMITS.automationRuns} only`);
  }
  const cut = Object.entries(raw.items ?? {}).filter(([, v]) => v.truncated).map(([name]) => name);
  if (cut.length) {
    out.push(`bot item list: newest ${LIMITS.itemPage * LIMITS.itemPages} items only for ${cut.join(', ')}`);
  }
  const unsafe = list(raw.bots?.bots).filter((b) => !isSafeName(b.name)).length;
  if (unsafe) out.push(`${unsafe} bot(s) skipped: the name cannot be passed as an argument`);
  return out;
}
