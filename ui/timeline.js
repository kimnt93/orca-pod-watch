import { s, h, clip } from './dom.js';
import { unknown } from './select.js';

const ROW = 9;
const MAX_STACK = 4;
const SHAPE = {
  worker: 'worker', automation: 'automation', 'item-opened': 'item', 'item-closed': 'item',
};

function ticks(from, to, hours) {
  const step = hours <= 3 ? 30 * 60e3 : hours <= 24 ? 3 * 3600e3 : 24 * 3600e3;
  const offset = new Date(to).getTimezoneOffset() * 60e3;
  const out = [];
  for (let at = Math.ceil((from - offset) / step) * step + offset; at < to; at += step) out.push(at);
  return out;
}

const clock = (at, hours) => (hours > 24
  ? new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  : new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }));

export function createTimeline(root, { onSelect }) {
  function render(data, hours, focus = null) {
    const now = Date.now();
    const from = now - hours * 3600e3;
    const width = Math.max(root.clientWidth, 300);
    const LABEL = width < 640 ? 92 : 170;
    const x = (at) => LABEL + ((at - from) / (now - from)) * (width - LABEL - 14);
    const names = new Map(data.bots.map((b) => [b.id, b.name]));
    const lanes = new Map();
    for (const event of data.events) {
      if (focus && event.botId !== focus) continue;
      if ((event.end ?? (event.kind === 'worker' && event.status === 'working' ? now : event.at)) < from) continue;
      const key = names.has(event.botId) ? event.botId : 'other';
      if (!lanes.has(key)) lanes.set(key, []);
      lanes.get(key).push(event);
    }
    if (!lanes.size) {
      const gap = unknown(data, ['inbox', 'automationRuns', 'items']);
      const text = gap === '…' ? 'Reading history…' : gap ? 'History could not be read.' : 'No history in this window.';
      root.replaceChildren(h('p', { class: 'empty', text }));
      return;
    }

    const marks = [];
    let y = 22;
    const sorted = [...lanes].sort((a, b) => b[1].length - a[1].length);
    for (const [lane, events] of sorted) {
      events.sort((a, b) => a.at - b.at);
      // Overlapping worker runs stack into sub-rows.
      const ends = [];
      const row = new Map();
      for (const event of events.filter((e) => e.kind === 'worker')) {
        let slot = ends.findIndex((end) => end <= event.at);
        if (slot < 0) slot = Math.min(ends.length, MAX_STACK - 1);
        ends[slot] = event.end ?? (event.status === 'working' ? now : event.at);
        row.set(event.id, slot);
      }
      const height = Math.max(1, ends.length) * ROW + 12;
      marks.push(
        s('line', { x1: 0, x2: width, y1: y + height, y2: y + height, class: 'lane' }),
        s('text', {
          x: 8, y: y + height / 2 + 4, class: 'lanename',
          text: clip(names.get(lane) ?? 'unattributed', LABEL < 120 ? 13 : 24),
        }),
      );
      for (const event of events) {
        marks.push(mark(event, x, y, height, row.get(event.id) ?? 0, from, now));
      }
      y += height;
    }

    // A narrow axis labels every other tick so the times do not run together.
    const grid = ticks(from, now, hours).flatMap((at, i) => [
      s('line', { x1: x(at), x2: x(at), y1: 16, y2: y, class: 'grid' }),
      width < 640 && i % 2 ? null : s('text', { x: x(at), y: 11, class: 'tick', text: clock(at, hours) }),
    ]).filter(Boolean);
    const scroll = root.scrollTop;
    root.replaceChildren(s('svg', { width, height: y + 6 },
      ...grid, ...marks,
      s('line', { x1: x(now), x2: x(now), y1: 14, y2: y, class: 'now' })));
    root.scrollTop = scroll;
  }

  function mark(event, x, top, height, slot, from, now) {
    const shape = SHAPE[event.kind] ?? 'mail';
    const cx = x(Math.max(event.at, from));
    const cy = top + height / 2;
    let node;
    if (shape === 'worker') {
      const end = event.end ?? (event.status === 'working' ? now : event.at);
      node = s('rect', {
        x: cx, y: top + 6 + slot * ROW, height: ROW - 2, rx: 3,
        width: Math.max(3, x(end) - cx),
      });
    } else if (shape === 'automation') {
      node = s('rect', { x: cx - 3.5, y: cy - 3.5, width: 7, height: 7 });
    } else if (shape === 'item') {
      node = s('path', { d: `M${cx},${cy - 5} L${cx + 5},${cy + 4} L${cx - 5},${cy + 4} z` });
    } else {
      node = s('circle', { cx, cy, r: 4 });
    }
    node.setAttribute('class', `event ${shape} ${event.kind}`);
    node.setAttribute('data-state', event.status ?? '');
    node.setAttribute('tabindex', '0');
    node.setAttribute('role', 'button');
    const label = `${new Date(event.at).toLocaleString()} · ${event.kind}`
      + `${event.status ? ` · ${event.status}` : ''}\n${event.title}`;
    node.append(s('title', { text: label }));
    node.addEventListener('click', () => onSelect(event.nodeId));
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') onSelect(event.nodeId);
    });
    return node;
  }

  return { render };
}
