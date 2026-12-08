// The dashboard. `transport` is the only thing that differs between the web page and the plugin.
import { h, ago, compact, fresh, initials, usageTitle } from './dom.js';
import { harnessIcon } from './icons.js';
import { rankBots, unknown } from './select.js';
import { createGraph } from './graph.js';
import { createFlow } from './flow.js';
import { createTimeline } from './timeline.js';
import { createDetail } from './detail.js';

const NARROW = 820;

const RUNNING = ['workers', 'work', 'items'];
const STATE = ['bots', 'worktrees', 'chats', ...RUNNING];

export function createApp(transport) {
  const $ = (id) => document.getElementById(id);
  const view = { tab: 'graph', scope: 'live', hours: 24, focus: null };
  let data = null;
  let stop = null;
  let heard = 0;
  let onScreen = true;
  let avatars = {};
  let askedAvatars = null;

  const avatar = (id) => avatars[id] ?? null;
  const face = (id, name) => (avatar(id)
    ? h('img', { class: 'face', src: avatar(id), alt: '' })
    : h('span', { class: 'face', text: initials(name) }));

  const detail = createDetail($('detail'), {
    transport,
    face,
    onSelect: (id) => select(id),
    onClose: () => {
      view.focus = null;
      graph.select(null);
      render();
    },
  });
  const graph = createGraph($('graph'), { onSelect: (id) => select(id), avatar });
  const flow = createFlow($('flow'), { onSelect: (id) => select(id), face });
  const timeline = createTimeline($('timeline'), { onSelect: (id) => select(id) });

  // A bot filters every view to itself; choosing it again shows everything.
  function select(id) {
    if (id.startsWith('bot:')) {
      if (view.focus === id) {
        detail.close();
        return;
      }
      view.focus = id;
    }
    graph.select(id);
    detail.open(id, data);
    render();
  }

  const roster = new Map();

  function renderRoster() {
    const list = $('roster');
    rankBots(data.bots).forEach((bot, index) => {
      let card = roster.get(bot.id);
      if (!card) {
        const parts = {
          portrait: h('span', { class: 'portrait' }),
          name: h('strong'),
          harness: h('span', { class: 'mark' }),
          state: h('span', { class: 'chip' }),
          meta: h('small'),
          tokens: h('small', { class: 'tokens' }),
        };
        const button = h('button', { type: 'button', class: 'bot', onClick: () => select(bot.id) },
          parts.portrait,
          h('span', { class: 'who' }, parts.name, parts.meta, parts.tokens,
            h('span', { class: 'line2' }, parts.state, parts.harness)));
        card = { item: h('li', {}, button), button, shown: null, mark: null, ...parts };
        roster.set(bot.id, card);
      }
      const { counts } = bot;
      const of = (needs, value) => unknown(data, needs, bot.name) ?? value;
      const gap = unknown(data, STATE, bot.name);
      const state = gap ? 'unknown' : bot.state;
      card.button.setAttribute('data-state', state);
      card.button.setAttribute('aria-pressed', String(view.focus === bot.id));
      card.button.classList.toggle('guess', !gap && bot.inferred);
      card.button.title = gap ? bot.name : `${bot.name}\n${bot.basis}${bot.inferred ? ' (inferred)' : ''}`;
      const picture = avatar(bot.id) ?? bot.name;
      if (card.shown !== picture) {
        card.shown = picture;
        card.portrait.replaceChildren(face(bot.id, bot.name));
      }
      if (card.mark !== bot.harness) {
        card.mark = bot.harness;
        card.harness.replaceChildren(harnessIcon(bot.harness), bot.harness ?? '');
      }
      card.name.textContent = bot.name;
      card.state.setAttribute('data-state', state);
      card.state.textContent = gap ? (gap === '…' ? 'reading…' : 'unknown')
        : `${bot.inferred ? '≈ ' : ''}${bot.paused ? 'paused' : bot.state}`;
      card.meta.textContent = `sessions ${of(['worktrees', 'chats'], counts.sessions)}`
        + ` · workers ${of(RUNNING, counts.workers)} · items ${of(['items'], counts.openItems)}`;
      card.meta.title = of(['worktrees', 'chats'],
        `${counts.workingSessions} sessions working · ${counts.worktrees} worktrees`);
      // Which folders are this bot's comes from the worktree list.
      const counting = !data.usage.scanned || unknown(data, ['worktrees'], bot.name);
      const use = counting ? null : data.usage.bots[bot.id];
      card.tokens.textContent = counting ? 'counting tokens…'
        : use ? `${compact(fresh(use))} new · ${compact(use.cacheRead)} cached (24 h)` : 'no Claude usage in 24 h';
      card.tokens.title = use ? usageTitle(use) : '';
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
    const count = (needs, list, test) => unknown(data, needs) ?? list.filter(test).length;
    const { usage } = data;
    const values = [
      ['working', 'bots working', count(STATE, data.bots, (b) => b.state === 'working')],
      ['waiting', 'bots waiting', count(STATE, data.bots, (b) => b.state === 'waiting')],
      ['idle', 'bots idle', count(STATE, data.bots, (b) => b.state === 'idle')],
      ['working', 'sessions working', count(['worktrees'], data.sessions, (x) => x.state === 'working')],
      ['working', 'workers running', count(RUNNING, data.workers, (w) => w.state === 'working')],
      ['open', 'PRs known open', count(['worktrees', 'work', 'items'], data.prs, (p) => p.state === 'open')],
      ['done', 'new Claude tokens, 24 h', usage.scanned ? compact(fresh(usage.all)) : '…',
        usage.scanned ? `All Claude Code transcripts on this computer.\n${usageTitle(usage.all)}` : 'counting'],
    ];
    for (const [state, name, value, title] of values) {
      let tile = tiles.get(name);
      if (!tile) {
        const number = h('b');
        tile = { number, node: h('div', { class: 'stat', 'data-state': state }, number, h('span', { text: name })) };
        tiles.set(name, tile);
        $('stats').append(tile.node);
      }
      tile.node.title = title ?? '';
      if (tile.number.textContent !== String(value)) tile.number.textContent = value;
    }
  }

  const table = (headers, rows) => h('table', {},
    h('thead', {}, h('tr', {}, ...headers.map((text) => h('th', { text })))),
    h('tbody', {}, ...rows));
  const open = (id, text) => h('button', { type: 'button', class: 'plain', text, onClick: () => select(id) });
  const chip = (state, text = state) => h('span', { class: 'chip', 'data-state': state, text });
  const cell = (label, ...children) => h('td', { 'data-label': label }, ...children);

  const empty = (needs, none) => {
    const gap = unknown(data, needs);
    const text = gap === '…' ? 'Reading…' : gap ? 'Could not be read.' : none;
    return h('p', { class: 'empty', text });
  };

  function renderSessions() {
    const trees = new Map(data.worktrees.map((t) => [t.id, t]));
    const bots = new Map(data.bots.map((b) => [b.id, b.name]));
    const prs = new Map(data.prs.map((p) => [p.id, p]));
    const rank = (x) => ({ working: 0, waiting: 1 })[x.state] ?? 2;
    const rows = data.sessions.filter((x) => !view.focus || x.botId === view.focus)
      .sort((a, b) => rank(a) - rank(b) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .map((x) => {
        const tree = trees.get(x.worktreeId);
        const pr = prs.get(tree?.prId);
        return h('tr', {},
          cell('Session', h('span', { class: 'named' }, harnessIcon(x.agent), open(x.id, x.title))),
          cell('Bot', bots.get(x.botId) ?? unknown(data, ['bots', 'chats']) ?? 'no bot'),
          cell('State', chip(x.state)),
          cell('Worktree', tree ? `${tree.repo ?? ''} · ${tree.name}` : ''),
          cell('PR', pr ? open(pr.id, `${pr.ref} (${pr.state})`) : null),
          cell('Updated', ago(x.updatedAt)));
      });
    $('view-sessions').replaceChildren(rows.length
      ? table(['Session', 'Bot', 'State', 'Worktree', 'PR', 'Updated'], rows)
      : empty(['worktrees'], 'No agent sessions listed.'));
  }

  function renderAutomations() {
    const bots = new Map(data.bots.map((b) => [b.id, b.name]));
    const rows = data.automations.filter((a) => !view.focus || a.botId === view.focus)
      .sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity))
      .map((a) => h('tr', {},
        cell('Automation', open(a.id, a.name)),
        cell('Bot', bots.get(a.botId) ?? ''),
        cell('Schedule', chip(a.enabled ? 'working' : 'idle', a.enabled ? 'enabled' : 'off')),
        cell('Next run', ago(a.nextRunAt)),
        cell('Last run', ago(a.lastRunAt)),
        cell('Last status', a.lastStatus ?? '')));
    $('view-automations').replaceChildren(rows.length
      ? table(['Automation', 'Bot', 'Schedule', 'Next run', 'Last run', 'Last status'], rows)
      : empty(['automations'], 'No automations.'));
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
    $('banner').title = notes.join('\n');
    $('banner').classList.toggle('bad', failed.length > 0);
    $('sources').replaceChildren(...data.sources.map((x) => h('li', {
      class: x.error ? 'bad' : '',
      text: `${x.key} — ${x.error ? x.error.code : 'ok'}${x.at ? `, read ${ago(x.at)}` : ''}`,
    })));
  }

  const narrow = () => document.body.classList.contains('narrow');

  function renderView() {
    if (view.tab === 'graph' && narrow()) flow.render(data, view.scope, view.focus);
    else if (view.tab === 'graph') graph.render(data, view.scope, view.focus);
    else if (view.tab === 'sessions') renderSessions();
    else renderAutomations();
  }

  function renderHistory() {
    timeline.render(data, view.hours, view.focus);
  }

  function render() {
    if (!data) return;
    document.body.classList.toggle('loading', data.loading || data.pending.length > 0);
    $('showall').hidden = !view.focus;
    renderStats();
    renderRoster();
    renderSources();
    renderView();
    renderHistory();
  }

  function status(state, text) {
    $('link').setAttribute('data-state', state);
    $('link').textContent = text;
  }

  async function loadAvatars() {
    const missing = data.bots.map((b) => b.id).join();
    if (askedAvatars === missing) return;
    askedAvatars = missing;
    try {
      avatars = await transport.avatars();
      render();
    } catch {
      askedAvatars = null;
    }
  }

  // Off screen means disconnected, which is what stops the CLI calls.
  function sync() {
    const wanted = !document.hidden && onScreen;
    if (wanted === Boolean(stop)) return;
    document.body.classList.toggle('still-hidden', !wanted);
    if (!wanted) {
      stop();
      stop = null;
      status('idle', 'paused');
      return;
    }
    stop = transport.watch({
      snapshot(next) {
        data = next;
        render();
        detail.refresh(data);
        if (!data.loading) loadAvatars();
      },
      alive() {
        heard = Date.now();
        status('working', 'live');
      },
      lost() {
        status('failed', 'reconnecting');
      },
    });
  }

  function press(group, key, value) {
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
      press('scope', 'scope', view.scope);
      if (data) renderView();
    });
  }
  for (const button of document.querySelectorAll('#range button')) {
    button.addEventListener('click', () => {
      view.hours = Number(button.dataset.hours);
      press('range', 'hours', button.dataset.hours);
      if (data) renderHistory();
    });
  }
  $('showall').addEventListener('click', () => detail.close());
  $('motion').addEventListener('click', () => {
    const still = document.body.classList.toggle('still');
    $('motion').setAttribute('aria-pressed', String(still));
    $('motion').title = still ? 'Resume motion' : 'Pause motion';
    $('motion').textContent = still ? '▶' : '❚❚';
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') detail.close();
  });

  new ResizeObserver(([entry]) => {
    const isNarrow = entry.contentRect.width < NARROW;
    const changed = isNarrow !== narrow();
    document.body.classList.toggle('narrow', isNarrow);
    if (changed) render();
    else if (data) renderHistory();
  }).observe(document.body);
  // Some hosts hide a frame without telling the document, so its visibility on screen is watched too.
  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    sync();
  }).observe(document.querySelector('header'));
  document.addEventListener('visibilitychange', sync);
  setInterval(() => {
    if (!data || !stop) return;
    if (heard) $('link').title = `last update ${ago(heard)}`;
    renderHistory();
  }, 60_000);

  sync();
}
