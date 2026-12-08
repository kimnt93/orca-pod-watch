import { h, ago } from './dom.js';
import { createGraph } from './graph.js';
import { createTimeline } from './timeline.js';
import { createDetail } from './detail.js';

const $ = (id) => document.getElementById(id);
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const view = { tab: 'graph', scope: 'live', hours: 24 };
let data = null;
let stream = null;
let heard = 0;

const detail = createDetail($('detail'), {
  onSelect: select,
  onClose: () => graph.select(null),
});
const graph = createGraph($('graph'), { onSelect: select, reduced });
const timeline = createTimeline($('timeline'), { onSelect: select });

function select(id) {
  graph.select(id);
  detail.open(id, data);
}

const initials = (name) => name.replace(/\(.*?\)/g, '').split(/[\s-]+/).filter(Boolean)
  .slice(0, 2).map((word) => word[0].toUpperCase()).join('');

const roster = new Map();

function renderRoster() {
  const rank = { working: 0, waiting: 1, idle: 2, unknown: 3 };
  const sorted = [...data.bots].sort(
    (a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name),
  );
  const list = $('roster');
  sorted.forEach((bot, index) => {
    let card = roster.get(bot.id);
    if (!card) {
      const parts = {
        face: h('span', { class: 'face' }),
        name: h('strong'),
        state: h('span', { class: 'chip' }),
        meta: h('small'),
      };
      const button = h('button', { type: 'button', class: 'bot', onClick: () => select(bot.id) },
        parts.face, h('span', { class: 'who' }, parts.name, parts.meta, parts.state));
      card = { item: h('li', {}, button), button, ...parts };
      roster.set(bot.id, card);
    }
    const { counts } = bot;
    card.button.setAttribute('data-state', bot.state);
    card.button.classList.toggle('guess', bot.inferred);
    card.button.title = `${bot.basis}${bot.inferred ? ' (inferred)' : ''}`;
    card.face.textContent = initials(bot.name);
    card.name.textContent = bot.name;
    card.state.setAttribute('data-state', bot.state);
    card.state.textContent = `${bot.inferred ? '≈ ' : ''}${bot.paused ? 'paused' : bot.state}`;
    card.meta.textContent = `sessions ${counts.sessions} · workers ${counts.workers} · `
      + `items ${counts.openItems}`;
    card.meta.title = `${counts.workingSessions} sessions working · ${counts.worktrees} worktrees`;
    // Moving a node that is already in place would drop focus and restart its animation.
    if (list.children[index] !== card.item) list.insertBefore(card.item, list.children[index] ?? null);
  });
  roster.forEach((card, id) => {
    if (data.bots.some((b) => b.id === id)) return;
    card.item.remove();
    roster.delete(id);
  });
}

const tiles = new Map();

function renderStats() {
  const count = (list, test) => list.filter(test).length;
  const values = [
    ['working', 'bots working', count(data.bots, (b) => b.state === 'working')],
    ['waiting', 'bots waiting', count(data.bots, (b) => b.state === 'waiting')],
    ['idle', 'bots idle', count(data.bots, (b) => b.state === 'idle')],
    ['working', 'sessions working', count(data.sessions, (x) => x.state === 'working')],
    ['working', 'workers running', count(data.workers, (w) => w.state === 'working')],
    ['open', 'PRs known open', count(data.prs, (p) => p.state === 'open')],
  ];
  for (const [state, name, value] of values) {
    let tile = tiles.get(name);
    if (!tile) {
      const number = h('b');
      tile = { number, node: h('div', { class: 'stat', 'data-state': state }, number, h('span', { text: name })) };
      tiles.set(name, tile);
      $('stats').append(tile.node);
    }
    if (tile.number.textContent !== String(value)) {
      tile.number.textContent = value;
      tile.node.classList.remove('bump');
      requestAnimationFrame(() => tile.node.classList.add('bump'));
    }
  }
}

function table(headers, rows) {
  return h('table', {},
    h('thead', {}, h('tr', {}, ...headers.map((text) => h('th', { text })))),
    h('tbody', {}, ...rows));
}

const open = (id, text) => h('button', { type: 'button', class: 'plain', text, onClick: () => select(id) });
const chip = (state, text = state) => h('span', { class: 'chip', 'data-state': state, text });

function renderSessions() {
  const trees = new Map(data.worktrees.map((t) => [t.id, t]));
  const bots = new Map(data.bots.map((b) => [b.id, b.name]));
  const prs = new Map(data.prs.map((p) => [p.id, p]));
  const rows = [...data.sessions]
    .sort((a, b) => (bots.get(a.botId) ?? '~').localeCompare(bots.get(b.botId) ?? '~')
      || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .map((x) => {
      const tree = trees.get(x.worktreeId);
      const pr = prs.get(tree?.prId);
      return h('tr', {},
        h('td', { text: bots.get(x.botId) ?? 'no bot' }),
        h('td', {}, open(x.id, x.title)),
        h('td', {}, chip(x.state)),
        h('td', { text: x.agent ?? '' }),
        h('td', { text: tree ? `${tree.repo ?? ''} · ${tree.name}` : '' }),
        h('td', {}, pr ? open(pr.id, `${pr.ref} (${pr.state})`) : null),
        h('td', { text: ago(x.updatedAt) }));
    });
  $('view-sessions').replaceChildren(rows.length
    ? table(['Bot', 'Session', 'State', 'Agent', 'Worktree', 'PR', 'Updated'], rows)
    : h('p', { class: 'empty', text: 'No agent sessions listed.' }));
}

function renderAutomations() {
  const bots = new Map(data.bots.map((b) => [b.id, b.name]));
  const rows = [...data.automations]
    .sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity))
    .map((a) => h('tr', {},
      h('td', {}, open(a.id, a.name)),
      h('td', { text: bots.get(a.botId) ?? '' }),
      h('td', {}, chip(a.enabled ? 'working' : 'idle', a.enabled ? 'enabled' : 'off')),
      h('td', { text: ago(a.nextRunAt) }),
      h('td', { text: ago(a.lastRunAt) }),
      h('td', { text: a.lastStatus ?? '' })));
  $('view-automations').replaceChildren(rows.length
    ? table(['Automation', 'Bot', 'Schedule', 'Next run', 'Last run', 'Last status'], rows)
    : h('p', { class: 'empty', text: 'No automations.' }));
}

function renderSources() {
  const failed = data.sources.filter((x) => x.error);
  const notes = [
    ...failed.slice(0, 3).map((x) => `${x.key}: ${x.error.code}${x.at ? ' (showing older data)' : ''}`),
    ...(failed.length > 3 ? [`${failed.length - 3} more sources failing`] : []),
    ...data.warnings,
  ];
  $('banner').hidden = !notes.length;
  $('banner').textContent = notes.join('  ·  ');
  $('banner').classList.toggle('bad', failed.length > 0);
  $('sources').replaceChildren(...data.sources.map((x) => h('li', {
    class: x.error ? 'bad' : '',
    text: `${x.key} — ${x.error ? x.error.code : 'ok'}${x.at ? `, read ${ago(x.at)}` : ''}`,
  })));
}

function renderView() {
  if (view.tab === 'graph') graph.render(data, view.scope);
  else if (view.tab === 'sessions') renderSessions();
  else renderAutomations();
}

function render() {
  if (!data) return;
  document.body.classList.toggle('loading', data.loading);
  renderStats();
  renderRoster();
  renderSources();
  renderView();
  timeline.render(data, view.hours);
  detail.refresh(data);
}

function status(state, text) {
  $('link').setAttribute('data-state', state);
  $('link').textContent = text;
}

// A hidden tab disconnects, which stops the server from calling the CLI.
function connect() {
  if (stream || document.hidden) return;
  stream = new EventSource('/api/events');
  const alive = () => {
    heard = Date.now();
    status('working', 'live');
  };
  stream.onmessage = (event) => {
    alive();
    data = JSON.parse(event.data);
    render();
  };
  stream.addEventListener('heartbeat', alive);
  stream.onerror = () => status('failed', 'reconnecting');
}

function disconnect() {
  stream?.close();
  stream = null;
  status('idle', 'paused');
}

function toggle(group, key, value) {
  for (const button of document.querySelectorAll(`#${group} button`)) {
    button.setAttribute('aria-pressed', String(button.dataset[key] === value));
  }
}

for (const button of document.querySelectorAll('[data-tab]')) {
  button.addEventListener('click', () => {
    view.tab = button.dataset.tab;
    for (const other of document.querySelectorAll('[data-tab]')) {
      other.setAttribute('aria-selected', String(other === button));
      $(`view-${other.dataset.tab}`).hidden = other !== button;
    }
    if (data) renderView();
  });
}
for (const button of document.querySelectorAll('#scope button')) {
  button.addEventListener('click', () => {
    view.scope = button.dataset.scope;
    toggle('scope', 'scope', view.scope);
    if (data) renderView();
  });
}
for (const button of document.querySelectorAll('#range button')) {
  button.addEventListener('click', () => {
    view.hours = Number(button.dataset.hours);
    toggle('range', 'hours', button.dataset.hours);
    if (data) timeline.render(data, view.hours);
  });
}

$('motion').addEventListener('click', () => {
  const still = document.body.classList.toggle('still');
  $('motion').setAttribute('aria-pressed', String(still));
  $('motion').textContent = still ? 'Resume motion' : 'Pause motion';
  if (still) $('graph').pauseAnimations();
  else $('graph').unpauseAnimations();
});

reduced.addEventListener('change', render);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('detail').hidden) detail.close();
});
document.addEventListener('visibilitychange', () => (document.hidden ? disconnect() : connect()));
window.addEventListener('resize', () => data && timeline.render(data, view.hours));
setInterval(() => {
  if (!data || document.hidden) return;
  if (heard) $('link').title = `last update ${ago(heard)}`;
  timeline.render(data, view.hours);
}, 30_000);

connect();
