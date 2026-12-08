// The same flow as an indented tree, for the narrow sidebar.
import { h } from './dom.js';
import { harnessIcon } from './icons.js';
import { selectGraph, unknown } from './select.js';

export function createFlow(root, { onSelect, face }) {
  function render(data, scope, focus) {
    const { columns, edges } = selectGraph(data, scope, focus);
    const nodes = new Map(Object.values(columns).flat().map((n) => [n.id, n]));
    const out = (id, kinds) => edges.filter((e) => e.from === id && kinds.includes(e.kind));
    const seen = new Set();

    function row(node, edge) {
      return h('button', {
        type: 'button', class: `leaf ${node.kind}`, 'data-state': node.state,
        title: edge ? `${edge.inferred ? 'Inferred: ' : 'Reported: '}${edge.why}` : null,
        onClick: () => onSelect(node.id),
      },
      node.harness ? harnessIcon(node.harness) : h('i', { class: 'pip' }),
      h('span', { class: 'what' }, h('b', { text: node.title }),
        h('small', { text: `${edge?.inferred ? '≈ ' : ''}${node.sub}` })));
    }

    function branch(id, edge, depth) {
      const node = nodes.get(id);
      if (!node) return null;
      seen.add(id);
      const next = depth < 3 ? out(id, ['tracks', 'pr']) : [];
      return h('li', {
        class: `${edge?.inferred ? 'inferred' : ''}${edge?.active ? ' active' : ''}`,
      }, row(node, edge),
      next.length ? h('ul', {}, ...next.map((e) => branch(e.to, e, depth + 1))) : null);
    }

    const needs = ['bots', 'worktrees', 'workers', 'chats', 'work', 'items'];
    const blocks = [];
    let quiet = 0;
    for (const bot of columns.bot) {
      if (bot.other) continue;
      const work = out(bot.id, ['owns', 'workspace']);
      const children = work.map((e) => branch(e.to, e, 1));
      const items = out(bot.id, ['item']).filter((e) => !seen.has(e.to))
        .map((e) => branch(e.to, e, 2));
      const mail = edges.filter((e) => e.kind === 'handoff' && (e.from === bot.id || e.to === bot.id));
      if (!focus && !children.length && !items.length) {
        quiet += 1;
        continue;
      }
      blocks.push(h('section', { class: 'tree' },
        h('button', { type: 'button', class: 'root', 'data-state': bot.state, onClick: () => onSelect(bot.id) },
          face(bot.id, bot.title), h('b', { text: bot.title }),
          h('span', { class: 'chip', 'data-state': bot.state, text: bot.sub })),
        children.length || items.length ? h('ul', {}, ...children, ...items)
          : h('p', { class: 'empty', text: unknown(data, needs, bot.title) ? 'Not all read yet.' : 'Nothing running or open.' }),
        focus && mail.length ? h('ul', { class: 'mailto' }, ...mail.map((e) => {
          const away = e.from === bot.id;
          const other = nodes.get(away ? e.to : e.from);
          return h('li', { class: e.inferred ? 'inferred' : '' },
            h('button', { type: 'button', onClick: () => onSelect(other.id), title: e.why },
              face(other.id, other.title),
              h('span', { text: `${e.inferred ? '≈ ' : ''}${away ? '→ to' : '← from'} ${other.title} · ${e.count}` })));
        })) : null));
    }
    if (unknown(data, needs)) blocks.push(h('p', { class: 'empty', text: 'Not all read yet.' }));
    else if (quiet) blocks.push(h('p', { class: 'empty', text: `${quiet} bot(s) with nothing live.` }));
    const scroll = root.parentElement.scrollTop;
    root.replaceChildren(...blocks);
    root.parentElement.scrollTop = scroll;
  }

  return { render };
}
