import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArgv, isSafeName } from '../lib/commands.js';
import { buildSnapshot, deriveBotState, parseTime, prKey, safeUrl, workerState } from '../lib/model.js';
import { cleanEnv, findOrca } from '../lib/orca.js';
import { CHAT, TREE, scenario } from './fixtures.js';

const NOW = Date.parse('2026-01-10T12:00:00Z');

function rawFrom(all, extra = {}) {
  const perBot = (key, shape) => Object.fromEntries(
    Object.entries(all[key]).map(([name, value]) => [name, shape(value)]),
  );
  return {
    bots: all['bot list'],
    worktrees: all['worktree ps'],
    inbox: all['orchestration inbox'],
    workers: { rows: all['orchestration worker-list'].workers, truncated: false },
    automations: all['automations list'],
    automationRuns: all['automations runs'],
    chats: perBot('bot chats', (v) => v),
    work: perBot('bot work list', (v) => v),
    items: perBot('bot item list', (v) => ({ rows: v.items, truncated: false })),
    sources: [],
    ...extra,
  };
}

const snapshot = (extra) => buildSnapshot(rawFrom(scenario(NOW), extra), NOW);
const edge = (snap, kind, from, to) => snap.edges.find(
  (e) => e.kind === kind && e.from === from && e.to === to,
);

test('bot states come from reported sessions, and guesses are marked', () => {
  const { snapshot: snap } = snapshot();
  const [ada, linus] = snap.bots;
  assert.deepEqual([ada.state, ada.inferred], ['working', false]);
  assert.deepEqual([linus.state, linus.inferred], ['waiting', true]);
});

test('bot state rules', () => {
  const base = { known: true, paused: false, own: [], items: [], workers: [] };
  assert.equal(deriveBotState({ ...base, known: false }).state, 'unknown');
  assert.equal(deriveBotState({ ...base, own: [{ state: 'waiting' }] }).state, 'waiting');
  assert.equal(deriveBotState({ ...base, items: [{ status: 'needs_you' }] }).inferred, false);
  assert.equal(deriveBotState({ ...base, items: [{ status: 'waiting' }] }).inferred, true);
  assert.deepEqual(
    [deriveBotState(base).state, deriveBotState(base).inferred], ['idle', true],
  );
  assert.equal(deriveBotState({ ...base, own: [{ state: 'idle' }] }).inferred, false);
});

test('mail between two bot chats is a reported handoff edge', () => {
  const { snapshot: snap } = snapshot();
  const handoff = edge(snap, 'handoff', 'bot:b-lead', 'bot:b-dev');
  assert.equal(handoff.inferred, false);
  assert.equal(handoff.active, true);
});

test('mail through a Run mailbox is attributed only as a marked guess', () => {
  const all = scenario(NOW);
  all['orchestration inbox'].messages = [{
    id: 'm3', type: 'question', from_handle: `orca_session_id:${CHAT.ada}`, to_handle: 'run:run_a',
    subject: 'q', body: 'q', created_at: '2026-01-10 11:59:00',
  }];
  const { snapshot: snap } = buildSnapshot(rawFrom(all), NOW);
  assert.equal(edge(snap, 'handoff', 'bot:b-lead', 'bot:b-dev').inferred, true);
});

test('worker ownership is a fact only when a work or item record says so', () => {
  const { snapshot: snap } = snapshot();
  assert.equal(edge(snap, 'owns', 'bot:b-dev', 'worker:ctx_1').inferred, false);
  const guessed = edge(snap, 'owns', 'bot:b-lead', 'worker:ctx_2');
  assert.equal(guessed.inferred, true);
  assert.match(guessed.why, /worktree/);
});

test('items and workers connect to pull requests once per pull request', () => {
  const { snapshot: snap } = snapshot();
  assert.equal(snap.prs.length, 1);
  assert.equal(snap.prs[0].id, 'pr:acme/demo#7');
  assert.equal(snap.prs[0].state, 'open');
  assert.ok(edge(snap, 'pr', 'item:i1', 'pr:acme/demo#7'));
  assert.ok(edge(snap, 'tracks', 'worker:ctx_1', 'item:i1'));
  assert.equal(edge(snap, 'pr', 'worker:ctx_1', 'pr:acme/demo#7').inferred, false);
});

test('details carry last ask and answer; the snapshot carries neither', () => {
  const { snapshot: snap, details } = snapshot();
  assert.equal(details.get('bot:b-dev').lastAsk, 'please do linus');
  assert.equal(details.get('bot:b-dev').lastAnswer, 'done with linus');
  const wire = JSON.stringify(snap);
  assert.ok(!wire.includes('please do'));
  assert.ok(!wire.includes('done with'));
  assert.ok(!wire.includes('onerror'));
});

test('a live worker shows session text only as a marked guess', () => {
  const { details } = snapshot();
  const worker = details.get('worker:ctx_1');
  assert.equal(worker.lastAsk, 'please do worker');
  assert.match(worker.askLabel, /inferred/);
  assert.match(worker.answerLabel, /inferred/);
  const settled = details.get('worker:ctx_2');
  assert.equal(settled.lastAsk, null);

  const all = scenario(NOW);
  const tree = all['worktree ps'].worktrees.find((w) => w.worktreeId === TREE.login);
  tree.agents.push({ ...tree.agents[0], orcaSessionId: '00000000-0000-4000-8000-000000000099', paneKey: 'p2' });
  const two = buildSnapshot(rawFrom(all), NOW).details.get('worker:ctx_1');
  assert.equal(two.lastAsk, null);
});

test('history holds mail, worker runs, automation runs and items, newest first', () => {
  const { snapshot: snap } = snapshot();
  const kinds = new Set(snap.events.map((e) => e.kind));
  for (const kind of ['handoff', 'worker_done', 'worker', 'automation', 'item-opened']) {
    assert.ok(kinds.has(kind), kind);
  }
  assert.deepEqual(snap.events.map((e) => e.at), [...snap.events.map((e) => e.at)].sort((a, b) => b - a));
});

test('caps are reported instead of passed off as complete', () => {
  const all = scenario(NOW);
  const { snapshot: snap } = buildSnapshot(rawFrom(all, {
    worktrees: { ...all['worktree ps'], truncated: true, totalCount: 900 },
    workers: { rows: all['orchestration worker-list'].workers, truncated: true, total: 900 },
  }), NOW);
  assert.ok(snap.warnings.some((w) => w.startsWith('worktree ps')));
  assert.ok(snap.warnings.some((w) => w.startsWith('worker-list')));
  assert.ok(snap.warnings.some((w) => w.includes('skipped')));
});

test('nothing read yet gives an empty, loading snapshot', () => {
  const { snapshot: snap } = buildSnapshot({ sources: [] }, NOW);
  assert.equal(snap.loading, true);
  assert.deepEqual(snap.bots, []);
});

test('worker state mapping', () => {
  const row = (projection) => ({ projection });
  assert.equal(workerState(row({ outcome: 'succeeded' })), 'succeeded');
  assert.equal(workerState(row({ outcome: 'in_progress', liveness: { verdict: 'exited' } })), 'unknown');
  assert.equal(workerState(row({ outcome: 'in_progress', liveness: { verdict: 'live' }, stage: { activity: 'working' } })), 'working');
  assert.equal(workerState(row({ outcome: 'in_progress', liveness: { verdict: 'live' }, attention: { requiresAction: true } })), 'waiting');
});

test('links, keys and times', () => {
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl('http://example.com'), null);
  assert.equal(safeUrl('https://u:p@example.com/'), null);
  assert.equal(prKey({ url: 'https://github.com/A/B/pull/4' }), 'a/b#4');
  assert.equal(prKey({ ref: 'pr:a/b#4' }), 'a/b#4');
  assert.equal(parseTime('2026-01-10 12:00:00'), NOW);
  assert.equal(parseTime('2026-01-10T12:00:00Z'), NOW);
  assert.equal(parseTime('nonsense'), null);
});

test('only listed read commands can be built, with values that cannot be flags', () => {
  assert.throws(() => buildArgv('check'), /not allowed/);
  assert.throws(() => buildArgv('toString'), /not allowed/);
  assert.throws(() => buildArgv('chats', { name: '--all' }), /unsafe/);
  assert.throws(() => buildArgv('workers', { cursor: '-x' }), /unsafe/);
  assert.equal(isSafeName('a\nb'), false);
  assert.deepEqual(buildArgv('chats', { name: 'A (b); rm -rf' }), [
    'bot', 'chats', '--bot', 'A (b); rm -rf', '--all', '--environment', 'local', '--json',
  ]);
});

test('session variables are removed and GNOME Orca is never chosen', () => {
  assert.deepEqual(
    cleanEnv({ HOME: '/h', ORCA_SESSION_ID: '1', ORCA_ENVIRONMENT: 'x', ORCA_USER_DATA_PATH: '/d' }),
    { NODE_COMPILE_CACHE: '/h/.cache/orca-monitor/compile-cache', HOME: '/h', ORCA_USER_DATA_PATH: '/d' },
  );
  assert.equal(findOrca({ ORCA_MONITOR_BIN: '/x/orca' }), '/x/orca');
  try {
    assert.notEqual(findOrca({ PATH: '/usr/bin' }), '/usr/bin/orca');
  } catch (error) {
    assert.match(error.message, /not found/);
  }
});

test('a PR recorded open is counted even when its item is too old to draw', () => {
  const pr = { ref: 'acme/widget#9', state: 'open', url: 'https://github.com/acme/widget/pull/9' };
  const { snapshot } = buildSnapshot({
    bots: { bots: [{ id: 'b1', name: 'Alpha' }] },
    items: { Alpha: { rows: [{ uid: 'i1', status: 'done', updatedAt: 0, links: [{ kind: 'pr', ref: pr.ref, pr }] }] } },
  });
  assert.equal(snapshot.items.length, 0);
  assert.equal(snapshot.prs.filter((p) => p.state === 'open').length, 1);
});
