// Runs the browser version on made-up data: `node scripts/demo.js`. Every bot, project, number and
// picture here is invented. It runs a stand-in for the orca CLI and an empty home folder, so
// nothing on this computer is read. The listing images in images/ were taken from it.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { projectKey } from '../lib/usage.js';

const SELF = fileURLToPath(import.meta.url);
const MIN = 60_000;
const HOUR = 60 * MIN;
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REPOS = { 'paper-kite': uuid(901), 'tide-table': uuid(902), 'moss-garden': uuid(903) };

// name, harness, role, colour, eye style
const BOTS = [
  ['Pip (Planner)', 'claude', 'Splits goals into small cards', [242, 166, 90], 0],
  ['Juniper (Developer)', 'claude', 'Builds features with tests', [92, 189, 140], 1],
  ['Marlow (Developer)', 'codex', 'Takes the fiddly refactors', [106, 158, 232], 2],
  ['Sable (Reviewer)', 'claude', 'Reads every diff twice', [178, 132, 224], 1],
  ['Orrin (DevOps)', 'claude', 'Keeps builds and releases green', [224, 108, 117], 0],
  ['Wren (Designer)', 'claude', 'Draws screens and states', [84, 190, 200], 2],
  ['Tansy (Tester)', 'codex', 'Breaks things on purpose', [208, 188, 86], 0],
].map(([name, agent, specialty, colour, eyes], i) => ({
  id: `demo-${i}`, name, agent, specialty, colour, eyes, chatId: uuid(i + 1),
}));
const [PIP, JUNIPER, MARLOW, SABLE, ORRIN, WREN, TANSY] = BOTS.map((b) => b.name);
const botNamed = (name) => BOTS.find((b) => b.name === name);

// repo, folder, owning bot, state of its one agent, what it was asked, what it said
const TREES = [
  ['paper-kite', 'offline-sync', JUNIPER, 'working', 'Queue edits while offline', 'Writing the conflict tests now.'],
  ['paper-kite', 'search-index', MARLOW, 'working', 'Index notes as they change', 'Index builds; measuring it next.'],
  ['tide-table', 'chart-zoom', WREN, 'working', 'Pinch to zoom the tide chart', 'Two states drawn, one to go.'],
  ['tide-table', 'push-alerts', JUNIPER, 'blocked', 'Alert before high water', 'Which quiet hours should apply?'],
  ['moss-garden', 'release-notes', ORRIN, 'done', 'Draft the release notes', 'Draft is ready to read.'],
  ['moss-garden', 'import-csv', TANSY, 'done', 'Try odd CSV files on import', 'Three odd files fail; filed.'],
];

// number, repo, state, checks, title
const PRS = [
  [41, 'paper-kite', 'open', 'success', 'Queue edits while offline'],
  [42, 'paper-kite', 'open', 'pending', 'Index notes as they change'],
  [17, 'tide-table', 'open', 'failure', 'Pinch to zoom'],
  [16, 'tide-table', 'merged', 'success', 'Cache the forecast'],
  [8, 'moss-garden', 'merged', 'success', 'CSV import'],
  [9, 'moss-garden', 'open', 'success', 'Release notes for 2.4'],
].map(([number, repo, state, checks, title]) => ({
  number, repo, state, checks, title, ref: `demo-org/${repo}#${number}`,
  url: `https://github.com/demo-org/${repo}/pull/${number}`,
}));

// bot, number, title, status, pr number, worker: [dispatch, started ago, ran for | null]
const ITEMS = [
  [JUNIPER, 12, 'Offline editing', 'in_progress', 41, ['ctx_a1', 2.2 * HOUR, null]],
  [JUNIPER, 14, 'High water alerts', 'waiting', null, ['ctx_a2', 50 * MIN, null]],
  [MARLOW, 7, 'Faster search', 'in_progress', 42, ['ctx_b1', 95 * MIN, null]],
  [WREN, 5, 'Zoomable tide chart', 'in_progress', 17, ['ctx_c1', 3 * HOUR, null]],
  [PIP, 21, 'Plan the 2.4 release', 'in_progress', null, null],
  [PIP, 22, 'Split the sync epic into cards', 'planned', null, null],
  [SABLE, 3, 'Review the offline queue', 'needs_you', 41, ['ctx_d1', 7 * HOUR, 40 * MIN]],
  [ORRIN, 9, 'Release notes for 2.4', 'waiting', 9, ['ctx_e1', 5 * HOUR, 90 * MIN]],
  [ORRIN, 8, 'Cache the forecast', 'done', 16, ['ctx_e2', 11 * HOUR, 2 * HOUR]],
  [TANSY, 4, 'CSV import edge cases', 'done', 8, ['ctx_f1', 16 * HOUR, 70 * MIN]],
];

const treeId = (repo, folder) => `${REPOS[repo]}::/demo/${repo}/${folder}`;
const treeOf = (dispatch) => ({
  ctx_a1: 0, ctx_a2: 3, ctx_b1: 1, ctx_c1: 2, ctx_d1: 0, ctx_e1: 4, ctx_e2: 4, ctx_f1: 5,
}[dispatch]);

export function answers(now = Date.now()) {
  const iso = (at) => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z');
  const session = (bot) => `orca_session_id:${botNamed(bot).chatId}`;
  const prOf = (number) => PRS.find((p) => p.number === number) ?? null;
  const per = (make) => Object.fromEntries(BOTS.map((b) => [b.name, make(b)]));

  const home = (bot, i) => ({
    worktreeId: `folder:${uuid(100 + i)}`, workspaceKind: 'folder-workspace', path: `/demo/bots/${i}`,
    repo: 'Bots', displayName: bot.name, bot: bot.name, botHome: true, lastActivityAt: now - MIN,
    agents: [{
      orcaSessionId: bot.chatId, paneKey: `home-${i}`, agentType: bot.agent,
      state: bot.name === PIP || bot.name === MARLOW ? 'working' : 'done',
      conversationName: `${bot.name.split(' ')[0]}’s desk`, updatedAt: now - (i + 1) * 2 * MIN,
      prompt: 'What is next?', lastAssistantMessage: 'Working through the open cards.', children: [],
    }],
  });
  const work = ([repo, folder, bot, state, asked, said], i) => ({
    worktreeId: treeId(repo, folder), workspaceKind: 'git', path: `/demo/${repo}/${folder}`, repo,
    displayName: folder, branch: `refs/heads/${folder}`, bot, lastActivityAt: now - MIN,
    linkedPR: PRS.find((p) => p.repo === repo && p.title.startsWith(asked.slice(0, 8))) ?? null,
    agents: [{
      orcaSessionId: uuid(200 + i), paneKey: `work-${i}`, agentType: botNamed(bot).agent, state,
      conversationName: asked, prompt: asked, lastAssistantMessage: said,
      updatedAt: now - (i + 1) * 90_000, stateStartedAt: now - 20 * MIN, children: [],
    }],
  });

  const dispatches = ITEMS.filter((item) => item[5]);
  const mail = [
    [PIP, JUNIPER, 'handoff', 'Offline editing is yours', 6 * HOUR],
    [PIP, MARLOW, 'handoff', 'Search needs a new index', 4 * HOUR],
    [PIP, WREN, 'handoff', 'Draw the zoom states', 3.2 * HOUR],
    [JUNIPER, SABLE, 'handoff', 'Please review the queue', 100 * MIN],
    [SABLE, JUNIPER, 'status', 'Two findings on the queue', 70 * MIN],
    [PIP, ORRIN, 'handoff', 'Release notes for 2.4', 5.1 * HOUR],
    [ORRIN, PIP, 'status', 'Draft notes are up', 3.5 * HOUR],
    [PIP, TANSY, 'handoff', 'Try odd files on import', 17 * HOUR],
    [TANSY, PIP, 'status', 'Import findings filed', 15 * HOUR],
    [WREN, PIP, 'status', 'Zoom states ready', 25 * MIN],
    [MARLOW, SABLE, 'handoff', 'Index change to look at', 6 * MIN],
  ];
  const runs = [
    ['a1', 'Nightly checks', [22 * HOUR, 'completed']],
    ['a1', 'Nightly checks', [45 * MIN, 'completed']],
    ['a2', 'Morning triage', [8 * HOUR, 'completed']],
    ['a3', 'Dependency report', [13 * HOUR, 'failed']],
  ];

  return {
    'bot list': {
      bots: BOTS.map(({ id, name, agent, specialty }) => ({ id, name, agent, specialty, paused: false, chats: { count: 1 } })),
    },
    'bot chats': per((bot) => ({
      chats: [{
        id: bot.chatId, title: `${bot.name.split(' ')[0]}’s desk`, home: true, closed: false,
        lastActivityAt: now - 5 * MIN, lastAsked: 'What is next?', lastSaid: 'Working through the open cards.',
      }],
    })),
    'bot work list': per((bot) => ({
      items: dispatches.filter((item) => item[0] === bot.name && !item[5][2]).map((item) => ({
        id: item[5][0], title: item[2], agent: bot.agent, state: 'working', dispatchId: item[5][0],
        workspace: treeId(...TREES[treeOf(item[5][0])].slice(0, 2)), pr: prOf(item[4]), startedAt: now - item[5][1],
      })),
    })),
    'bot item list': per((bot) => ({
      items: ITEMS.filter((item) => item[0] === bot.name).map(([, number, title, status, pr, run]) => ({
        uid: `item-${bot.id}-${number}`, number, title, status, description: title, doneMeans: 'Checks pass.',
        createdAt: now - (run ? run[1] + 20 * MIN : 9 * HOUR), updatedAt: now - 30 * MIN,
        closedAt: status === 'done' ? now - (run[1] - run[2]) : null, chat: { id: bot.chatId, title: `${bot.name.split(' ')[0]}’s desk` },
        links: [
          ...(run ? [{
            kind: 'dispatch', ref: run[0], title, startedAt: now - run[1], pr: prOf(pr),
            state: run[2] ? 'completed' : 'working', settledAt: run[2] ? now - run[1] + run[2] : null,
            report: run[2] ? { subject: `${title}: done`, body: 'Tests pass.' } : null,
          }] : []),
          ...(pr ? [{ kind: 'pr', ref: prOf(pr).ref, pr: prOf(pr) }] : []),
        ],
      })),
    })),
    'worktree ps': { worktrees: [...BOTS.map(home), ...TREES.map(work)], totalCount: BOTS.length + TREES.length },
    'orchestration inbox': {
      messages: mail.map(([from, to, type, subject, ago], i) => ({
        id: `mail-${i}`, type, from_handle: session(from), to_handle: session(to), subject,
        body: `${subject}.`, created_at: iso(now - ago),
      })),
    },
    'orchestration worker-list': {
      workers: dispatches.map(([, , , , , [dispatch, started, ran]]) => ({
        dispatchId: dispatch, taskId: `task-${dispatch}`, resource: { worktreeId: treeId(...TREES[treeOf(dispatch)].slice(0, 2)) },
        projection: {
          outcome: ran ? 'succeeded' : 'in_progress',
          liveness: { verdict: ran ? 'exited' : 'live', observedAt: now - (ran ? started - ran : 0) },
          stage: { activity: dispatch === 'ctx_a2' ? 'blocked' : 'working' },
          provider: { id: dispatch === 'ctx_b1' ? 'codex' : 'claude', model: dispatch === 'ctx_b1' ? 'codex' : 'claude' },
        },
      })),
    },
    'automations list': {
      automations: [
        ['a1', 'Nightly checks', 4, true, 11 * HOUR], ['a2', 'Morning triage', 0, true, 16 * HOUR],
        ['a3', 'Dependency report', 6, false, 0],
      ].map(([id, name, bot, enabled, next]) => ({
        id, name, enabled, nextRunAt: now + next, lastRunAt: now - 8 * HOUR, rrule: 'FREQ=DAILY',
        timezone: 'UTC', prompt: `${name}.`, bot: { botId: BOTS[bot].id },
      })),
      items: ['a1', 'a2', 'a3'].map((id) => ({ automationId: id, usageSummary: { lastRunStatus: id === 'a3' ? 'failed' : 'completed' } })),
    },
    'automations runs': {
      runs: runs.map(([automationId, title, [ago, status]], i) => ({
        id: `run-${i}`, automationId, title, status, trigger: 'scheduled', startedAt: now - ago,
      })),
    },
  };
}

function png(size, paint) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) raw.set(paint(x / size, y / size), y * (size * 4 + 1) + 1 + x * 4);
  }
  const chunk = (type, body) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length);
    out.write(type, 4);
    body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const dot = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 < r ** 2;
const box = (x, y, left, top, right, bottom) => x >= left && x < right && y >= top && y < bottom;

// A little robot head: antenna, face plate and one of three kinds of eyes.
function avatar({ colour, eyes }) {
  const dark = [20, 26, 36, 255];
  return png(128, (x, y) => {
    if (dot(x, y, 0.5, 0.14, 0.06) || box(x, y, 0.48, 0.16, 0.52, 0.26)) return [235, 240, 248, 255];
    if (box(x, y, 0.2, 0.26, 0.8, 0.8)) {
      const eye = [0.37, 0.63].some((cx) => [
        dot(x, y, cx, 0.46, 0.07), box(x, y, cx - 0.07, 0.43, cx + 0.07, 0.49), box(x, y, cx - 0.05, 0.39, cx + 0.05, 0.53),
      ][eyes]);
      return eye || box(x, y, 0.36, 0.64, 0.64, 0.69) ? dark : [235, 240, 248, 255];
    }
    return [...colour, 255];
  });
}

// Three linked nodes, for the plugin's icon.
export function icon() {
  const nodes = [[0.28, 0.3, [92, 189, 140]], [0.72, 0.36, [242, 166, 90]], [0.46, 0.73, [106, 158, 232]]];
  const near = (x, y, [ax, ay], [bx, by]) => {
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    return dot(x, y, ax + t * (bx - ax), ay + t * (by - ay), 0.028);
  };
  return png(256, (x, y) => {
    const hit = nodes.find(([cx, cy]) => dot(x, y, cx, cy, 0.13));
    if (hit) return [...hit[2], 255];
    const wire = nodes.some((a, i) => near(x, y, a, nodes[(i + 1) % nodes.length]));
    return wire ? [150, 166, 196, 255] : [14, 20, 32, 255];
  });
}

// Writes the pretend home folder and returns the environment that points the dashboard at it.
export function prepare(dir) {
  const bin = join(dir, 'orca');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${SELF}" --as-cli "$@"\n`, { mode: 0o755 });
  const bots = join(dir, 'bots');
  BOTS.forEach((bot, i) => {
    mkdirSync(join(bots, String(i)), { recursive: true });
    writeFileSync(join(bots, String(i), 'bot.json'), JSON.stringify({ id: bot.id }));
    writeFileSync(join(bots, String(i), 'avatar.png'), avatar(bot));
  });
  const claude = join(dir, 'claude');
  const paths = [...BOTS.map((_, i) => `/demo/bots/${i}`), ...TREES.map(([repo, folder]) => `/demo/${repo}/${folder}`)];
  paths.forEach((path, i) => {
    mkdirSync(join(claude, projectKey(path)), { recursive: true });
    const lines = Array.from({ length: 12 + ((i * 7) % 20) }, (_, n) => JSON.stringify({
      type: 'assistant', timestamp: new Date(Date.now() - (n + 1) * 11 * MIN).toISOString(),
      message: {
        id: `demo-${i}-${n}`,
        usage: {
          input_tokens: 40 + n, output_tokens: 900 + ((i * 131 + n * 53) % 1500),
          cache_read_input_tokens: 60_000 + i * 900, cache_creation_input_tokens: 2_000 + ((n * 211) % 4000),
        },
      },
    }));
    writeFileSync(join(claude, projectKey(path), 'demo.jsonl'), `${lines.join('\n')}\n`);
  });
  return {
    HOME: dir, XDG_CACHE_HOME: join(dir, 'cache'), POD_WATCH_BIN: bin,
    POD_WATCH_BOTS_DIR: bots, POD_WATCH_CLAUDE_DIR: claude,
  };
}

function asCli(argv) {
  const words = argv.slice(0, argv.findIndex((a) => a.startsWith('--'))).join(' ');
  const at = argv.indexOf('--bot');
  const found = answers()[words];
  const result = at >= 0 ? found?.[argv[at + 1]] : found;
  process.stdout.write(JSON.stringify(result ? { ok: true, result } : { ok: false, error: { code: 'invalid_argument' } }));
}

if (process.argv[1] === SELF) {
  if (process.argv[2] === '--as-cli') asCli(process.argv.slice(3));
  else if (process.argv[2] === '--icon') writeFileSync(process.argv[3], icon());
  else {
    const dir = mkdtempSync(join(tmpdir(), 'pod-watch-demo-'));
    const server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
      env: { PATH: process.env.PATH, POD_WATCH_PORT: process.env.POD_WATCH_PORT ?? '4777', ...prepare(dir) },
      stdio: 'inherit',
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
    server.on('exit', (code) => {
      rmSync(dir, { recursive: true, force: true });
      process.exit(code ?? 0);
    });
  }
}
