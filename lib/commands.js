// The only orca invocations this program can make: the reads below, and two that show something
// in Orca when a person clicks. `orchestration inbox` is a plain SELECT in the Orca runtime;
// `orchestration check` consumes mail and must never be added here.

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

const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WORKTREE_ID = /^[0-9a-f-]{36}::\/[^\u0000-\u001f\u007f]{1,1000}$/;

function matching(value, pattern, what) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`unsafe ${what}`);
  return value;
}

// What a click may do. Kept apart from the reads so no polling path can reach them.
const OPENERS = {
  chat: ({ chatId, name }) => [
    'bot', 'chats', 'open', matching(chatId, CHAT_ID, 'chat id'), ...bot(name), '--focus',
  ],
  // The same as clicking the workspace in Orca's sidebar.
  workspace: ({ worktreeId }) => [
    'worktree', 'activate', '--worktree', `id:${matching(worktreeId, WORKTREE_ID, 'worktree id')}`,
  ],
};

function build(table, command, params) {
  if (!Object.hasOwn(table, command)) throw new Error(`command not allowed: ${command}`);
  return [...table[command](params), ...TAIL];
}

export const buildArgv = (command, params = {}) => build(BUILDERS, command, params);
export const buildOpenArgv = (kind, params = {}) => build(OPENERS, kind, params);
