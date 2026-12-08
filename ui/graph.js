import { s, clip, ago } from './dom.js';

const HOUR = 3600 * 1000;
const COLUMNS = [
  { key: 'bot', title: 'Bots', x: 150, w: 220, h: 38 },
  { key: 'work', title: 'Workers and sessions', x: 450, w: 220, h: 34 },
  { key: 'item', title: 'Items', x: 750, w: 220, h: 34 },
  { key: 'pr', title: 'Pull requests', x: 1050, w: 190, h: 34 },
];
const WIDTH = 1250;
const GAP = 8;
const TOP = 34;
const MAX_ROWS = 40;
const LIVE = new Set(['working', 'waiting', 'idle']);
const RANK = { working: 0, waiting: 1, idle: 2, unknown: 3 };

export function selectGraph(data, scope, now = Date.now()) {
  const window = scope === 'live' ? HOUR : 24 * HOUR;
  const bots = [...data.bots].sort(
    (a, b) => RANK[a.state] - RANK[b.state] || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0),
  );
  const workers = data.workers.filter((w) => LIVE.has(w.state) || now - w.at < window);
  const busyTrees = new Set(workers.map((w) => w.worktreeId));
  const sessions = data.sessions.filter((x) => !x.own && x.botId
    && (x.state === 'working' || x.state === 'waiting') && !busyTrees.has(x.worktreeId));
  const linked = new Set(workers.map((w) => w.itemId).filter(Boolean));
  const items = data.items.filter((i) => linked.has(i.id)
    || (i.open && i.status !== 'planned')
    || (scope === 'day' && now - i.updatedAt < window));

  const columns = {
    bot: bots.map((b) => ({
      id: b.id, title: b.name, state: b.state, inferred: b.inferred,
      sub: `${b.state}${b.inferred ? ' ≈' : ''} · ${ago(b.lastActivityAt, now) || 'no chat'}`,
    })),
    work: [
      ...workers.map((w) => ({
        id: w.id, title: w.title, state: w.state,
        sub: `${w.state} · ${w.agent ?? 'worker'}`,
      })),
      ...sessions.map((x) => ({
        id: x.id, title: x.title, state: x.state, sub: `${x.state} · ${x.agent ?? ''} session`,
      })),
    ],
    item: items.map((i) => ({
      id: i.id, title: i.title, state: i.status,
      sub: `${i.number ? `#${i.number} · ` : ''}${i.status.replace('_', ' ')}`,
    })),
    pr: [],
  };

  const present = new Set([...columns.bot, ...columns.work, ...columns.item].map((n) => n.id));
  const prs = new Map(data.prs.map((p) => [p.id, p]));
  const handoffWindow = scope === 'live' ? 24 * HOUR : 7 * 24 * HOUR;
  const tracked = new Set(data.edges.filter((e) => e.kind === 'tracks' && present.has(e.from))
    .map((e) => e.to));
  const itemPr = new Set(data.edges.filter((e) => e.kind === 'pr' && present.has(e.from)
    && e.from.startsWith('item:')).map((e) => e.to));
  const edges = data.edges.filter((e) => {
    if (!present.has(e.from) || !(present.has(e.to) || prs.has(e.to))) return false;
    if (e.kind === 'item') return !tracked.has(e.to);
    if (e.kind === 'handoff') return now - (e.lastAt ?? 0) < handoffWindow;
    // A worker's PR already shown through its item needs no second line.
    if (e.kind === 'pr' && e.from.startsWith('worker:')) return !itemPr.has(e.to);
    return true;
  });
  columns.pr = [...new Set(edges.map((e) => e.to))].filter((id) => prs.has(id)).map((id) => {
    const pr = prs.get(id);
    return {
      id, title: pr.ref.slice(pr.ref.indexOf('/') + 1), full: pr.ref, state: pr.state,
      sub: `${pr.state}${pr.checks && pr.checks !== 'none' ? ` · checks ${pr.checks}` : ''}`,
    };
  });
  return { columns, edges };
}

// Chains through workers come first, then what hangs off a bot alone; within each group a node
// follows the rows of its sources, which keeps lines from crossing.
function order(columns, edges) {
  const row = new Map(columns.bot.map((node, i) => [node.id, i]));
  const chain = new Set(columns.work.map((node) => node.id));
  for (const key of ['work', 'item', 'pr']) {
    const weight = (node) => {
      const incoming = edges.filter((e) => e.to === node.id && row.has(e.from));
      const through = incoming.filter((e) => chain.has(e.from));
      if (through.length) chain.add(node.id);
      const from = (through.length ? through : incoming).map((e) => row.get(e.from));
      const mean = from.length ? from.reduce((a, b) => a + b, 0) / from.length : 1000;
      return through.length || key === 'work' ? mean : 10000 + mean;
    };
    const weights = new Map(columns[key].map((node) => [node.id, weight(node)]));
    columns[key].sort((a, b) => weights.get(a.id) - weights.get(b.id));
    columns[key].forEach((node, i) => row.set(node.id, i));
  }
}

function curve(a, b, kind) {
  if (kind === 'handoff') {
    const bend = Math.min(140, 30 + Math.abs(a.y - b.y) * 0.35);
    // Opposite directions leave from different heights so both stay visible.
    const shift = a.y < b.y ? -6 : 6;
    return `M${a.x},${a.y + shift} C${a.x - bend},${a.y + shift} ${b.x - bend},${b.y + shift} ${b.x},${b.y + shift}`;
  }
  const x1 = a.x + a.w;
  const mid = (x1 + b.x) / 2;
  return `M${x1},${a.y} C${mid},${a.y} ${mid},${b.y} ${b.x},${b.y}`;
}

export function createGraph(svg, { onSelect, reduced }) {
  const nodes = new Map();
  const lines = new Map();
  const heads = s('g');
  const edgeLayer = s('g');
  const nodeLayer = s('g');
  const marker = s('marker', {
    id: 'arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 6, markerHeight: 6,
    orient: 'auto-start-reverse',
  }, s('path', { d: 'M0,0 L8,4 L0,8 z', class: 'arrowhead' }));
  svg.append(s('defs', {}, marker), heads, edgeLayer, nodeLayer);
  let current = { edges: [] };
  let selected = null;
  let hovered = null;

  function highlight() {
    const focus = hovered ?? selected;
    const lit = new Set(focus && nodes.has(focus) ? [focus] : []);
    for (const forward of [true, false]) {
      const queue = [...lit].slice(0, 1);
      while (queue.length) {
        const id = queue.shift();
        for (const e of current.edges) {
          const [from, to] = forward ? [e.from, e.to] : [e.to, e.from];
          if (from !== id || lit.has(to)) continue;
          lit.add(to);
          if (e.kind !== 'handoff') queue.push(to);
        }
      }
    }
    svg.classList.toggle('focused', lit.size > 0);
    nodes.forEach((entry, id) => {
      entry.group.classList.toggle('lit', lit.has(id));
      entry.group.classList.toggle('selected', id === selected);
    });
    lines.forEach(({ group, edge }) => {
      group.classList.toggle('lit', lit.has(edge.from) && lit.has(edge.to));
    });
  }

  function createNode(node, column) {
    const title = s('text', { x: 18, y: -3, class: 'title' });
    const sub = s('text', { x: 18, y: 11, class: 'sub' });
    const tip = s('title');
    const group = s('g', { class: 'node enter', tabindex: 0, role: 'button' },
      tip,
      s('rect', { class: 'box', width: column.w, height: column.h, y: -column.h / 2, rx: 9 }),
      s('circle', { class: 'halo', cx: 9, cy: 0, r: 4 }),
      s('circle', { class: 'pip', cx: 9, cy: 0, r: 3.5 }),
      title, sub);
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
    return { group, title, sub, tip };
  }

  function drawEdge(edge, d) {
    let entry = lines.get(edge.id);
    if (!entry) {
      const path = s('path', { class: 'wire' });
      const tip = s('title');
      const group = s('g', {}, tip, path);
      entry = { group, path, tip, dots: [], d: '', edge };
      edgeLayer.append(group);
      lines.set(edge.id, entry);
    }
    entry.edge = edge;
    entry.group.setAttribute('class',
      `edge ${edge.kind}${edge.inferred ? ' inferred' : ''}${edge.active ? ' active' : ''}`);
    entry.tip.textContent = `${edge.inferred ? 'Inferred: ' : 'Reported: '}${edge.why}`
      + `${edge.kind === 'handoff' ? ` (${edge.count} message(s))` : ''}`;
    if (edge.kind === 'handoff') entry.path.setAttribute('marker-end', 'url(#arrow)');
    const moved = entry.d !== d;
    entry.d = d;
    entry.path.setAttribute('d', d);
    const flowing = edge.active && !reduced.matches;
    if (flowing && (moved || entry.dots.length === 0)) {
      entry.dots.splice(0).forEach((dot) => dot.remove());
      for (const delay of [0, 0.9]) {
        const dot = s('circle', { r: 2.8, class: 'particle' },
          s('animateMotion', { dur: '1.8s', begin: `${delay}s`, repeatCount: 'indefinite', path: d }));
        entry.dots.push(dot);
        entry.group.append(dot);
      }
    } else if (!flowing) {
      entry.dots.splice(0).forEach((dot) => dot.remove());
    }
  }

  function render(data, scope) {
    const { columns, edges } = selectGraph(data, scope);
    order(columns, edges);
    const place = new Map();
    const labels = [];
    let height = 200;
    for (const column of COLUMNS) {
      const all = columns[column.key];
      const shown = column.key === 'bot' ? all : all.slice(0, MAX_ROWS);
      labels.push(s('text', { x: column.x, y: 16, class: 'column', text: `${column.title} · ${all.length}` }));
      shown.forEach((node, i) => {
        const y = TOP + i * (column.h + GAP) + column.h / 2;
        place.set(node.id, { x: column.x, y, w: column.w, node, column });
      });
      const end = TOP + shown.length * (column.h + GAP);
      if (all.length > shown.length) {
        labels.push(s('text', { x: column.x, y: end + 12, class: 'more', text: `+${all.length - shown.length} more not drawn` }));
      }
      if (!all.length) {
        labels.push(s('text', { x: column.x, y: TOP + 20, class: 'more', text: 'nothing right now' }));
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
      entry.group.setAttribute('aria-label', `${node.title}, ${node.sub}`);
      entry.title.textContent = clip(node.title, column.w > 200 ? 30 : 25);
      entry.sub.textContent = clip(node.sub, column.w > 200 ? 38 : 32);
      entry.tip.textContent = `${node.full ?? node.title}\n${node.sub}`;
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
    current = { edges: drawn };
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
