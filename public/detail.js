import { h } from './dom.js';

const CHATS = new Set(['bot', 'session', 'worker']);

// Kinds that have a chat say so when Orca reports no text, so a gap is not mistaken for silence.
function textBlock(title, value, expected) {
  if (value) return [h('h3', { text: title }), h('div', { class: 'quote', text: value })];
  return expected ? [h('h3', { text: title }), h('p', { class: 'note', text: 'Not reported by Orca.' })] : [];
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
          class: e.inferred ? 'badge guess' : 'badge',
          title: e.why,
          text: e.inferred ? '≈ inferred' : e.kind,
        }),
        e.inferred ? h('small', { text: e.why }) : null);
    })),
  ];
}

export function createDetail(root, { onSelect, onClose }) {
  let openId = null;
  let last = '';

  function close() {
    openId = null;
    last = '';
    root.hidden = true;
    root.replaceChildren();
    onClose();
  }

  async function load(id, data) {
    let detail = null;
    try {
      const response = await fetch(`/api/detail?id=${encodeURIComponent(id)}`);
      if (response.ok) detail = await response.json();
    } catch {
      detail = null;
    }
    if (openId !== id) return;
    const signature = JSON.stringify([id, detail]);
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
    root.replaceChildren(
      shut,
      h('p', { class: 'kind', text: detail.kind }),
      h('h2', { text: detail.title }),
      h('p', {},
        h('span', { class: 'chip', 'data-state': detail.status, text: detail.status }),
        detail.inferred ? h('span', { class: 'badge guess', text: '≈ inferred' }) : null),
      h('dl', {}, ...detail.fields.flatMap(([name, value]) => [
        h('dt', { text: name }), h('dd', { text: value }),
      ])),
      ...textBlock(detail.askLabel ?? 'Last ask', detail.lastAsk, CHATS.has(detail.kind)),
      ...textBlock(detail.answerLabel ?? 'Last answer', detail.lastAnswer, CHATS.has(detail.kind)),
      ...(detail.prs.length ? [
        h('h3', { text: 'Pull requests' }),
        h('ul', { class: 'rel' }, ...detail.prs.map((pr) => h('li', {},
          pr.url
            ? h('a', { href: pr.url, target: '_blank', rel: 'noopener noreferrer', text: pr.ref })
            : h('span', { text: pr.ref }),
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
    );
    root.scrollTop = scroll;
  }

  return {
    open(id, data) {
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
