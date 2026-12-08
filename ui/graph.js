import { s, clip, initials } from './dom.js';
import { harnessPath } from './icons.js';
import { order, selectGraph, unknown } from './select.js';

const COLUMNS = [
  { key: 'bot', title: 'Bots', x: 80, w: 220, h: 40, needs: ['bots'] },
  {
    key: 'work', title: 'Workers and sessions', x: 340, w: 220, h: 36,
    needs: ['worktrees', 'workers', 'chats', 'work', 'items'],
  },
  { key: 'item', title: 'Items', x: 600, w: 220, h: 36, needs: ['items'] },
  { key: 'pr', title: 'Pull requests', x: 860, w: 190, h: 36, needs: ['worktrees', 'work', 'items'] },
];
const WIDTH = 1055;
const GAP = 8;
const TOP = 34;
const MAX_ROWS = 40;

function curve(a, b, kind) {
  if (kind === 'handoff') {
    const bend = Math.min(75, 24 + Math.abs(a.y - b.y) * 0.2);
    // Opposite directions leave from different heights so both stay visible.
    const shift = a.y < b.y ? -6 : 6;
    return `M${a.x},${a.y + shift} C${a.x - bend},${a.y + shift} ${b.x - bend},${b.y + shift} ${b.x},${b.y + shift}`;
  }
  const x1 = a.x + a.w;
  const mid = (x1 + b.x) / 2;
  return `M${x1},${a.y} C${mid},${a.y} ${mid},${b.y} ${b.x},${b.y}`;
}

export function createGraph(svg, { onSelect, avatar }) {
  const nodes = new Map();
  const lines = new Map();
  const heads = s('g');
  const edgeLayer = s('g');
  const nodeLayer = s('g');
  svg.append(s('defs', {},
    s('marker', {
      id: 'arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: 'auto',
    }, s('path', { d: 'M0,0 L8,4 L0,8 z', class: 'arrowhead' })),
    s('clipPath', { id: 'face' }, s('circle', { cx: 20, cy: 0, r: 14 }))), heads, edgeLayer, nodeLayer);
  let current = [];
  let selected = null;
  let hovered = null;

  function highlight() {
    const focus = hovered ?? selected;
    const lit = new Set(focus && nodes.has(focus) ? [focus] : []);
    for (const forward of [true, false]) {
      const queue = [...lit].slice(0, 1);
      while (queue.length) {
        const id = queue.shift();
        for (const e of current) {
          const [from, to] = forward ? [e.from, e.to] : [e.to, e.from];
          if (from !== id || lit.has(to)) continue;
          lit.add(to);
          if (e.kind !== 'handoff') queue.push(to);
        }
      }
    }
    // A focused bot's view is already filtered, so only the pointer dims there.
    svg.classList.toggle('focused', lit.size > 0 && (hovered !== null || !selected?.startsWith('bot:')));
    nodes.forEach((entry, id) => {
      entry.group.classList.toggle('lit', lit.has(id));
      entry.group.classList.toggle('selected', id === selected);
    });
    lines.forEach(({ group, edge }) => {
      group.classList.toggle('lit', lit.has(edge.from) && lit.has(edge.to));
    });
  }

  function createNode(node, column) {
    const isBot = node.kind === 'bot';
    const left = isBot ? 40 : 18;
    const title = s('text', { x: left, y: -3, class: 'title' });
    const sub = s('text', { x: left, y: 11, class: 'sub' });
    const tip = s('title');
    const box = s('rect', { class: 'box', width: column.w, height: column.h, y: -column.h / 2, rx: 9 });
    const group = s('g', { class: 'node enter', tabindex: 0, role: 'button' }, tip, box, title, sub);
    const entry = { group, title, sub, tip, image: null, mark: null };
    if (isBot) {
      entry.mark = s('text', { x: 20, y: 4, class: 'initials' });
      group.append(s('circle', { class: 'ring', cx: 20, cy: 0, r: 15 }), entry.mark);
    } else {
      group.append(s('circle', { class: 'pip', cx: 9, cy: 0, r: 3.5 }));
    }
    if (node.harness) {
      group.append(s('path', {
        class: `glyph h-${node.harness}`, d: harnessPath(node.harness),
        transform: `translate(${column.w - 18},${column.h / 2 - 16}) scale(.75)`,
      }));
    }
    group.addEventListener('click', () => onSelect(node.id));
    group.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      onSelect(node.id);
    });
    for (const [on, off] of [['mouseenter', 'mouseleave'], ['focus', 'blur']]) {
      group.addEventListener(on, () => { hovered = node.id; highlight(); });
      group.addEventListener(off, () => { hovered = null; highlight(); });
    }
    nodeLayer.append(group);
    return entry;
  }

  function drawFace(entry, node) {
    const url = avatar(node.id);
    entry.mark.textContent = url ? '' : initials(node.title);
    if (url && !entry.image) {
      entry.image = s('image', {
        x: 6, y: -14, width: 28, height: 28, href: url, 'clip-path': 'url(#face)',
      });
      entry.group.append(entry.image);
    }
  }

  function drawEdge(edge, d) {
    let entry = lines.get(edge.id);
    if (!entry) {
      const path = s('path', { class: 'wire' });
      const flow = s('path', { class: 'flow' });
      const tip = s('title');
      const group = s('g', {}, tip, path, flow);
      entry = { group, path, flow, tip, edge };
      edgeLayer.append(group);
      lines.set(edge.id, entry);
    }
    entry.edge = edge;
    entry.group.setAttribute('class',
      `edge ${edge.kind}${edge.inferred ? ' inferred' : ''}${edge.active ? ' active' : ''}`);
    entry.tip.textContent = `${edge.inferred ? 'Inferred: ' : 'Reported: '}${edge.why}`
      + `${edge.kind === 'handoff' ? ` (${edge.count} message(s))` : ''}`;
    if (edge.kind === 'handoff') entry.path.setAttribute('marker-end', 'url(#arrow)');
    entry.path.setAttribute('d', d);
    entry.flow.setAttribute('d', edge.active ? d : '');
  }

  function render(data, scope, focus) {
    const { columns, edges } = selectGraph(data, scope, focus);
    order(columns, edges);
    const place = new Map();
    const labels = [];
    let height = 200;
    for (const column of COLUMNS) {
      const all = columns[column.key];
      const shown = column.key === 'bot' ? all : all.slice(0, MAX_ROWS);
      const gap = unknown(data, column.needs);
      labels.push(s('text', { x: column.x, y: 16, class: 'column', text: `${column.title} · ${gap ?? all.length}` }));
      shown.forEach((node, i) => {
        const y = TOP + i * (column.h + GAP) + column.h / 2;
        place.set(node.id, { x: column.x, y, w: column.w, node, column });
      });
      const end = TOP + shown.length * (column.h + GAP);
      if (all.length > shown.length) {
        labels.push(s('text', { x: column.x, y: end + 12, class: 'more', text: `+${all.length - shown.length} more not drawn` }));
      }
      if (!all.length) {
        const text = gap === '…' ? 'reading…' : gap ? 'could not be read' : 'nothing right now';
        labels.push(s('text', { x: column.x, y: TOP + 20, class: 'more', text }));
      }
      height = Math.max(height, end + 24);
    }
    heads.replaceChildren(...labels);
    svg.setAttribute('viewBox', `0 0 ${WIDTH} ${height}`);

    for (const [id, { x, y, node, column }] of place) {
      let entry = nodes.get(id);
      if (!entry) {
        entry = createNode(node, column);
        nodes.set(id, entry);
      }
      entry.group.style.transform = `translate(${x}px, ${y}px)`;
      entry.group.setAttribute('data-state', node.state);
      entry.group.classList.toggle('guess', Boolean(node.inferred));
      entry.group.classList.toggle('partner', Boolean(node.other));
      entry.group.setAttribute('aria-label', `${node.title}, ${node.sub}`);
      entry.title.textContent = clip(node.title, column.key === 'bot' ? 27 : column.w > 200 ? 31 : 25);
      entry.sub.textContent = clip(node.sub, column.w > 200 ? 33 : 30);
      entry.tip.textContent = `${node.full ?? node.title}\n${node.sub}`;
      if (node.kind === 'bot') drawFace(entry, node);
    }
    nodes.forEach((entry, id) => {
      if (place.has(id)) return;
      entry.group.remove();
      nodes.delete(id);
    });

    const drawn = edges.filter((e) => place.has(e.from) && place.has(e.to));
    drawn.forEach((e) => drawEdge(e, curve(place.get(e.from), place.get(e.to), e.kind)));
    const keep = new Set(drawn.map((e) => e.id));
    lines.forEach((entry, id) => {
      if (keep.has(id)) return;
      entry.group.remove();
      lines.delete(id);
    });
    current = drawn;
    highlight();
  }

  return {
    render,
    select(id) {
      selected = id;
      highlight();
    },
  };
}
