// The only orca invocations this program can make. Every entry is a read.
// `orchestration inbox` is a plain SELECT in the Orca runtime; `orchestration check`
// consumes mail and must never be added here.

const TAIL = ['--environment', 'local', '--json'];

export const LIMITS = Object.freeze({
  worktrees: 300,
  inbox: 200,
  workerPage: 100,
  workerPages: 2,
  itemPage: 100,
  itemPages: 2,
  automationRuns: 100,
});

const CURSOR = /^[A-Za-z0-9_=+/.:][A-Za-z0-9_=+/.:-]{0,2000}$/;

export function isSafeName(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 120
    && !value.startsWith('-')
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function bot(name) {
  if (!isSafeName(name)) throw new Error('unsafe bot name');
  return ['--bot', name];
}

function page(cursor) {
  if (cursor === undefined) return [];
  if (typeof cursor !== 'string' || !CURSOR.test(cursor)) throw new Error('unsafe cursor');
  return ['--cursor', cursor];
}

const BUILDERS = {
  bots: () => ['bot', 'list'],
  chats: ({ name }) => ['bot', 'chats', ...bot(name), '--all'],
  work: ({ name }) => ['bot', 'work', 'list', ...bot(name)],
  items: ({ name, cursor }) => [
    'bot', 'item', 'list', ...bot(name), '--all',
    '--limit', String(LIMITS.itemPage), ...page(cursor),
  ],
  worktrees: () => ['worktree', 'ps', '--limit', String(LIMITS.worktrees)],
  inbox: () => ['orchestration', 'inbox', '--limit', String(LIMITS.inbox), '--full'],
  workers: ({ cursor }) => [
    'orchestration', 'worker-list',
    '--limit', String(LIMITS.workerPage), '--full', ...page(cursor),
  ],
  automations: () => ['automations', 'list'],
  automationRuns: () => ['automations', 'runs', '--limit', String(LIMITS.automationRuns)],
};

export function buildArgv(command, params = {}) {
  if (!Object.hasOwn(BUILDERS, command)) throw new Error(`command not allowed: ${command}`);
  return [...BUILDERS[command](params), ...TAIL];
}
