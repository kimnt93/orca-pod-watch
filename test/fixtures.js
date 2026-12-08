// Invented data in the shapes of `orca ... --json`. Nothing here is real CLI output.
export const MARKUP = '<img src=x onerror="document.title=1"><script>alert(1)</script>';

export function scenario(now = Date.now()) {
  const iso = (at) => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z');
  const bots = [
    { id: 'b-lead', name: 'Ada (Lead)', agent: 'claude', paused: false, specialty: 'Plans work', chats: { count: 1 } },
    { id: 'b-dev', name: 'Linus (Developer)', agent: 'claude', paused: false, specialty: 'Builds', chats: { count: 1 } },
    { id: 'b-flag', name: '--all', agent: 'claude', paused: false, specialty: 'bad name', chats: { count: 0 } },
  ];
  const chat = (id, title, asked, said) => ({
    id, title, lastActivityAt: now - 60_000, lastAsked: asked, lastSaid: said, home: true, self: false, closed: false,
  });
  const agent = (sid, state, extra = {}) => ({
    orcaSessionId: sid, paneKey: `pane-${sid}`, state, agentType: 'claude', conversationName: `chat ${sid}`,
    prompt: `please do ${sid}`, lastAssistantMessage: `done with ${sid}`, updatedAt: now - 30_000,
    stateStartedAt: now - 90_000, children: [], ...extra,
  });
  const tree = (id, extra) => ({
    worktreeId: id, repo: 'demo', displayName: id, branch: `refs/heads/${id}`, status: 'inactive',
    lastActivityAt: now - 5_000, parentWorktreeId: null, linkedPR: null, agents: [], ...extra,
  });
  const pr = { number: 7, url: 'https://github.com/acme/demo/pull/7', state: 'open', checks: 'success', title: 'Add login' };

  return {
    'bot list': { bots, unreachable: [] },
    'bot chats': {
      'Ada (Lead)': { chats: [chat('s-ada', 'Release planning', MARKUP, `answer ${MARKUP}`)] },
      'Linus (Developer)': { chats: [chat('s-linus', 'Login feature', 'build login', 'working on it')] },
    },
    'bot work list': {
      'Linus (Developer)': {
        items: [{ id: 'w1', title: 'Build login', agent: 'claude', state: 'working', dispatchId: 'ctx_1', workspace: 'wt-login', pr, startedAt: now - 600_000 }],
        workspaces: [],
      },
      'Ada (Lead)': { items: [], workspaces: [] },
    },
    'bot item list': {
      'Linus (Developer)': {
        items: [{
          uid: 'i1', number: 3, title: 'Login page', description: 'A login page', doneMeans: 'tests pass',
          status: 'in_progress', createdAt: now - 3_600_000, updatedAt: now - 60_000, chat: { title: 'Login feature' },
          links: [
            { kind: 'dispatch', ref: 'ctx_1', title: 'Build login', state: 'working', startedAt: now - 600_000, settledAt: null, report: null, pr },
            { kind: 'pr', ref: 'acme/demo#7', pr: null },
          ],
        }],
      },
      'Ada (Lead)': { items: [] },
    },
    'worktree ps': {
      worktrees: [
        tree('home-ada', { bot: 'Ada (Lead)', botHome: true, agents: [agent('s-ada', 'working')] }),
        tree('home-linus', { bot: 'Linus (Developer)', botHome: true, agents: [agent('s-linus', 'done')] }),
        tree('wt-login', { bot: 'Linus (Developer)', linkedPR: pr, agents: [agent('s-worker', 'working')] }),
        tree('wt-spare', { bot: 'Ada (Lead)' }),
      ],
      truncated: false, totalCount: 4, hostScope: { hostIds: ['local'], omittedHostIds: [] },
    },
    'orchestration inbox': {
      messages: [
        { id: 'm1', type: 'handoff', from_handle: 'orca_session_id:s-ada', to_handle: 'orca_session_id:s-linus', subject: 'Please build login', body: MARKUP, created_at: iso(now - 120_000), run_id: 'run_a' },
        { id: 'm2', type: 'worker_done', from_handle: 'structworker_1', to_handle: 'run:run_a', subject: 'Login built', body: 'ok', created_at: iso(now - 90_000), run_id: 'run_a' },
      ],
    },
    'orchestration worker-list': {
      workers: [
        {
          dispatchId: 'ctx_1', taskId: 'task_1', runId: 'run_a', agentTerminalHandle: 'structworker_1', terminalState: 'active',
          resource: { worktreeId: 'wt-login' },
          projection: { outcome: 'in_progress', liveness: { verdict: 'live', observedAt: now }, stage: { activity: 'working' }, provider: { model: 'demo-model' } },
        },
        {
          dispatchId: 'ctx_2', taskId: 'task_2', runId: 'run_b', resource: { worktreeId: 'wt-spare' },
          projection: { outcome: 'succeeded', liveness: { verdict: 'exited', observedAt: now - 1_000 } },
        },
      ],
      page: { total: 2, hasMore: false },
    },
    'automations list': {
      automations: [{ id: 'a1', name: 'Nightly check', prompt: 'check', enabled: true, nextRunAt: now + 3_600_000, rrule: 'FREQ=DAILY', timezone: 'UTC', bot: { botId: 'b-lead' } }],
      items: [],
    },
    'automations runs': {
      runs: [{ id: 'r1', automationId: 'a1', title: 'Nightly check run', status: 'completed', trigger: 'scheduled', startedAt: now - 7_200_000, outputSnapshot: { content: 'all fine' } }],
    },
  };
}
