import { h, compact, fresh } from './dom.js';
import { harnessIcon } from './icons.js';
import { unknown } from './select.js';

const CHATS = new Set(['bot', 'session', 'worker']);
const OPEN_LABEL = { chat: 'Open chat in Orca', workspace: 'Open workspace in Orca' };
const OPEN_HINT = {
  chat: 'Shows this bot chat in its tab.',
  workspace: 'The same as clicking it in Orca’s sidebar; Orca may wake a sleeping agent there.',
};

// Kinds that have a chat say so when Orca reports no text, so a gap is not mistaken for silence.
function textBlock(title, value, expected) {
  if (value) return [h('h3', { text: title }), h('div', { class: 'quote', text: value })];
  return expected ? [h('h3', { text: title }), h('p', { class: 'note', text: 'Not reported by Orca.' })] : [];
}

function usageFor(id, data) {
  // Which folders belong to a node comes from the worktree list.
  if (!data.usage?.scanned || unknown(data, ['worktrees'])) return { counting: true };
  if (id.startsWith('bot:')) {
    return {
      use: data.usage.bots[id],
      covers: 'Claude Code in this bot’s home and the worktrees listed under it',
    };
  }
  const node = [...data.workers, ...data.sessions].find((n) => n.id === id);
  if (!node?.worktreeId) return null;
  return {
    use: data.usage.worktrees[node.worktreeId],
    covers: 'every Claude Code session in this worktree, not only this one',
  };
}

function usageBlock(id, data) {
  const found = usageFor(id, data);
  if (!found) return [];
  if (found.counting) {
    return [h('h3', { text: 'Tokens, last 24 h' }), h('p', { class: 'note', text: 'Counting…' })];
  }
  const { use, covers } = found;
  return [
    h('h3', { text: 'Tokens, last 24 h' }),
    use ? h('dl', { class: 'usage' }, ...[
      ['New (input + output + cache write)', fresh(use)],
      ['Input', use.input], ['Output', use.output],
      ['Cache write', use.cacheWrite], ['Cache read', use.cacheRead], ['Replies', use.messages],
    ].flatMap(([name, value]) => [
      h('dt', { text: name }), h('dd', { text: compact(value), title: value.toLocaleString() }),
    ])) : h('p', { class: 'note', text: 'No Claude Code usage recorded.' }),
    h('p', { class: 'note', text: `Counts ${covers}. Other harnesses are not counted.` }),
  ];
}

function connections(id, data, names, onSelect) {
  const rows = data.edges.filter((e) => e.from === id || e.to === id).slice(0, 40);
  if (!rows.length) return [];
  return [
    h('h3', { text: 'Connections' }),
    h('ul', { class: 'rel' }, ...rows.map((e) => {
      const other = e.from === id ? e.to : e.from;
      return h('li', {},
        h('button', {
          type: 'button', onClick: () => onSelect(other),
          text: `${e.from === id ? '→' : '←'} ${names.get(other) ?? other}`,
        }),
        h('span', {
          class: e.inferred ? 'badge guess' : 'badge', title: e.why,
          text: e.inferred ? '≈ inferred' : e.kind,
        }),
        e.inferred ? h('small', { text: e.why }) : null);
    })),
  ];
}

export function createDetail(root, { transport, onSelect, onClose, face }) {
  let openId = null;
  let last = '';
  let answer = '';

  function close() {
    if (!openId) return;
    openId = null;
    last = '';
    root.hidden = true;
    root.replaceChildren();
    onClose();
  }

  async function show(id, status) {
    status.textContent = 'Asking Orca…';
    try {
      const result = await transport.open(id);
      answer = !result.ok ? result.reason
        : result.noWindow ? 'Orca activated it, but reports no window on this computer to show it.'
          : result.focused ? 'Orca reports the chat is focused.' : 'Orca accepted the request.';
    } catch (error) {
      answer = `Orca could not open it (${error.code ?? 'error'}).`;
    }
    status.textContent = answer;
  }

  function link(pr) {
    if (!pr.url) return h('span', { text: pr.ref });
    if (!transport.openUrl) {
      return h('a', { href: pr.url, target: '_blank', rel: 'noopener noreferrer', text: pr.ref });
    }
    return h('button', {
      type: 'button', title: pr.url, text: `${pr.ref} ↗`, onClick: () => transport.openUrl(pr.url),
    });
  }

  async function load(id, data) {
    let detail = null;
    try {
      detail = await transport.detail(id);
    } catch {
      detail = null;
    }
    if (openId !== id) return;
    const usage = usageFor(id, data);
    const reading = data.pending.length > 0;
    const signature = JSON.stringify([id, detail, usage, reading]);
    if (signature === last) return;
    last = signature;
    const scroll = root.scrollTop;
    const shut = h('button', { type: 'button', class: 'close', 'aria-label': 'Close details', text: '×', onClick: close });
    if (!detail) {
      root.replaceChildren(shut, h('p', { class: 'empty', text: 'No record for this node any more.' }));
      return;
    }
    const names = new Map([
      ...data.bots.map((b) => [b.id, b.name]),
      ...[...data.workers, ...data.items, ...data.sessions].map((n) => [n.id, n.title]),
      ...data.prs.map((p) => [p.id, p.ref]),
    ]);
    const harness = [...data.bots, ...data.workers].find((n) => n.id === id)?.harness
      ?? data.sessions.find((n) => n.id === id)?.agent;
    const status = h('p', { class: 'note', role: 'status', text: answer });
    const parts = [
      shut,
      h('p', { class: 'kind', text: detail.kind }),
      h('div', { class: 'heading' },
        id.startsWith('bot:') ? face(id, detail.title) : null,
        h('h2', { text: detail.title })),
      h('p', {},
        h('span', reading ? { class: 'chip', text: 'reading…' }
          : { class: 'chip', 'data-state': detail.status, text: detail.status }),
        !reading && detail.inferred ? h('span', { class: 'badge guess', text: '≈ inferred' }) : null,
        harness ? h('span', { class: 'badge' }, harnessIcon(harness), ` ${harness}`) : null),
      detail.open && transport.open ? h('p', {}, h('button', {
        type: 'button', class: 'primary', title: OPEN_HINT[detail.open],
        text: `${OPEN_LABEL[detail.open]} ↗`, onClick: () => show(id, status),
      })) : null,
      status,
      detail.open && transport.open
        ? h('p', { class: 'note', text: OPEN_HINT[detail.open] }) : null,
      reading ? h('p', { class: 'note', text: 'Still reading from Orca: this may be incomplete.' }) : null,
      h('dl', {}, ...detail.fields.flatMap(([name, value]) => [
        h('dt', { text: name }), h('dd', { text: value }),
      ])),
      ...usageBlock(id, data),
      ...textBlock(detail.askLabel ?? 'Last ask', detail.lastAsk, CHATS.has(detail.kind)),
      ...textBlock(detail.answerLabel ?? 'Last answer', detail.lastAnswer, CHATS.has(detail.kind)),
      ...(detail.prs.length ? [
        h('h3', { text: 'Pull requests' }),
        h('ul', { class: 'rel' }, ...detail.prs.map((pr) => h('li', {},
          link(pr),
          h('span', { class: 'chip', 'data-state': pr.state, text: pr.state }),
          pr.title ? h('small', { text: pr.title }) : null))),
      ] : []),
      ...(detail.related?.length ? [
        h('h3', { text: 'Sessions, workers and open items' }),
        h('ul', { class: 'rel' }, ...detail.related.slice(0, 60).map((r) => h('li', {},
          h('button', { type: 'button', text: r.label, onClick: () => onSelect(r.id) }),
          h('span', { class: 'chip', 'data-state': r.state, text: r.state })))),
      ] : []),
      ...(detail.worktrees?.length ? [
        h('h3', { text: `Worktrees (${detail.worktrees.length})` }),
        h('ul', { class: 'rel' }, ...detail.worktrees.slice(0, 60).map((w) => h('li', { text: w }))),
      ] : []),
      ...connections(id, data, names, onSelect),
      ...detail.notes.map((note) => h('p', { class: 'note', text: note })),
    ];
    // replaceChildren would print an absent part as the word "null".
    root.replaceChildren(...parts.filter(Boolean));
    root.scrollTop = scroll;
  }

  return {
    open(id, data) {
      if (id !== openId) answer = '';
      openId = id;
      root.hidden = false;
      load(id, data);
    },
    refresh(data) {
      if (openId) load(openId, data);
    },
    close,
  };
}
