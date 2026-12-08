// The plugin worker against the fake orca, and the parts only the plugin has.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { deflateSync } from 'node:zlib';
import { createAvatars, shrinkPng } from '../lib/avatars.js';
import { buildOpenArgv } from '../lib/commands.js';
import { fit, usageView } from '../lib/service.js';
import { createUsage, projectKey } from '../lib/usage.js';
import { page } from '../scripts/build.js';
import { selectGraph } from '../ui/select.js';
import { fakeBin } from './fake-bin.js';
import { CHAT, TREE } from './fixtures.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pod-watch-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function worker(t) {
  const dir = scratch(t);
  const log = join(dir, 'calls.jsonl');
  const before = { ...process.env };
  Object.assign(process.env, {
    POD_WATCH_BIN: fakeBin(dir),
    POD_WATCH_TTL_SCALE: '0.01',
    XDG_CACHE_HOME: join(dir, 'cache'),
    POD_WATCH_CLAUDE_DIR: join(dir, 'claude'),
    POD_WATCH_BOTS_DIR: join(dir, 'bots'),
    FAKE_LOG: log,
  });
  const module = await import(`../worker.js?${Math.random()}`);
  const handlers = {};
  module.default({ panels: { handle: (name, handler) => { handlers[name] = handler; } } });
  t.after(() => {
    module.deactivate();
    process.env = before;
  });
  const calls = () => {
    try {
      return readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l).argv.slice(0, -3));
    } catch {
      return [];
    }
  };
  async function ready() {
    for (let i = 0; i < 400; i += 1) {
      const { snapshot } = handlers.snapshot({});
      if (snapshot.items.length && snapshot.workers.length && snapshot.usage.scanned) return snapshot;
      await sleep(25);
    }
    throw new Error('worker never filled');
  }
  return { handlers, calls, ready };
}

const opens = (calls) => calls.filter((c) => c[0] === 'worktree' && c[1] === 'activate' || c[2] === 'open');

test('the worker asks orca only because a panel asked, and then goes quiet', async (t) => {
  const { handlers, calls } = await worker(t);
  await sleep(200);
  assert.equal(calls().length, 0);
  handlers.snapshot({});
  await sleep(1_500);
  const settled = calls().length;
  assert.ok(settled > 5);
  await sleep(500);
  assert.equal(calls().length, settled, 'no calls without another request');
});

test('an unchanged picture is answered with its revision only', async (t) => {
  const { handlers, ready } = await worker(t);
  await ready();
  await sleep(1_000);
  const { revision } = handlers.snapshot({});
  assert.deepEqual(handlers.snapshot({ revision }), { revision });
});

test('reading never opens; a click opens exactly the chat or workspace of that node', async (t) => {
  const { handlers, calls, ready } = await worker(t);
  const snapshot = await ready();
  for (const bot of snapshot.bots) handlers.detail({ id: bot.id });
  assert.deepEqual(opens(calls()), []);
  assert.equal(handlers.detail({ id: 'bot:b-lead' }).open, 'chat');
  assert.equal(handlers.detail({ id: 'worker:ctx_1' }).open, 'workspace');

  assert.deepEqual(await handlers.open({ id: 'bot:b-lead' }), { ok: true, kind: 'chat', focused: true, noWindow: false });
  assert.deepEqual(await handlers.open({ id: 'worker:ctx_1' }), { ok: true, kind: 'workspace', focused: null, noWindow: true });
  assert.deepEqual(opens(calls()), [
    ['bot', 'chats', 'open', CHAT.ada, '--bot', 'Ada (Lead)', '--focus'],
    ['worktree', 'activate', '--worktree', `id:${TREE.login}`],
  ]);
  for (const id of ['bot:nope', '--focus', 'pr:acme/demo#7', undefined]) {
    assert.equal((await handlers.open({ id })).ok, false);
  }
  assert.equal(opens(calls()).length, 2);
});

test('open arguments cannot be read as flags', () => {
  assert.throws(() => buildOpenArgv('chat', { chatId: '--focus', name: 'a' }), /unsafe/);
  assert.throws(() => buildOpenArgv('chat', { chatId: CHAT.ada, name: '-x' }), /unsafe/);
  assert.throws(() => buildOpenArgv('workspace', { worktreeId: 'folder:abc' }), /unsafe/);
  assert.throws(() => buildOpenArgv('terminal', {}), /not allowed/);
});

const reply = (id, at, usage, extra = {}) => `${JSON.stringify({
  type: 'assistant', timestamp: new Date(at).toISOString(),
  message: { id, usage, content: [{ type: 'text', text: 'secret words' }] }, ...extra,
})}\n`;
const use = (input, output, read, write) => ({
  input_tokens: input, output_tokens: output,
  cache_read_input_tokens: read, cache_creation_input_tokens: write,
});

test('token usage counts each reply once, inside 24 h, reading only what was appended', async (t) => {
  const root = scratch(t);
  const now = Date.now();
  const folder = join(root, projectKey('/work/demo/login'));
  mkdirSync(join(folder, 'session', 'subagents'), { recursive: true });
  const file = join(folder, 'session.jsonl');
  writeFileSync(file, [
    reply('m1', now - 1_000, use(1, 2, 3, 4)),
    reply('m1', now - 900, use(1, 5, 3, 4)),
    reply('old', now - 30 * 3600_000, use(100, 100, 100, 100)),
    `${JSON.stringify({ type: 'user', text: '"output_tokens": 999' })}\n`,
    'not json "output_tokens": 1\n',
  ].join(''));
  writeFileSync(join(folder, 'session', 'subagents', 'a.jsonl'), reply('m2', now - 500, use(10, 20, 30, 40)));
  const usage = createUsage({ root });
  await usage.scan();
  assert.deepEqual(usage.totals().all, { input: 11, output: 25, cacheRead: 33, cacheWrite: 44, messages: 2 });

  // A half-written line is left for the next pass.
  const line = reply('m3', now, use(1, 1, 1, 1));
  appendFileSync(file, line.slice(0, 40));
  await usage.scan();
  assert.equal(usage.totals().all.messages, 2);
  appendFileSync(file, line.slice(40));
  await usage.scan();
  await usage.scan();
  assert.equal(usage.totals().all.messages, 3);
  assert.ok(!JSON.stringify([...usage.totals().projects]).includes('secret'));
});

test('usage is given to the bot whose home or worktree the transcripts are in', () => {
  const sum = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, messages: 1 };
  const projects = new Map([['-w-a', sum], ['-w-b', sum]]);
  const view = usageView({ scanned: true, since: 0, all: sum, projects }, [
    { id: 'wt:a', path: '/w/a', botId: 'bot:1' },
    { id: 'wt:b', path: '/w/b', botId: 'bot:1' },
    { id: 'wt:a2', path: '/w.a', botId: 'bot:1' },
  ]);
  assert.equal(view.bots['bot:1'].input, 2);
});

function png(size, colour) {
  const rows = Buffer.concat(Array.from({ length: size }, () => Buffer.concat(
    [Buffer.from([0]), Buffer.concat(Array.from({ length: size }, () => Buffer.from(colour)))],
  )));
  const chunk = (type, body) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length);
    out.write(type, 4);
    body.copy(out, 8);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function indexedPng() {
  const chunk = (type, body) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length);
    out.write(type, 4);
    body.copy(out, 8);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(4, 0);
  header.writeUInt32BE(4, 4);
  header.set([8, 3, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('PLTE', Buffer.from([255, 0, 0, 0, 255, 0])), chunk('tRNS', Buffer.from([255])),
    chunk('IDAT', deflateSync(Buffer.from([0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('avatars are shrunk, keyed by bot id, and bad files fall back quietly', (t) => {
  const dir = scratch(t);
  const small = shrinkPng(png(256, [200, 10, 30, 255]), 64);
  assert.equal(small.readUInt32BE(16), 64);
  assert.equal(shrinkPng(Buffer.from('not a png')), null);
  for (const [folder, id, bytes] of [['a', 'b-1', png(128, [1, 2, 3, 255])], ['b', 'b-2', Buffer.from('x')]]) {
    mkdirSync(join(dir, folder));
    writeFileSync(join(dir, folder, 'bot.json'), JSON.stringify({ id }));
    writeFileSync(join(dir, folder, 'avatar.png'), bytes);
  }
  const found = createAvatars({ dir })();
  const palette = shrinkPng(indexedPng(), 2);
  assert.equal(palette.readUInt32BE(16), 2);
  assert.deepEqual(Object.keys(found), ['bot:b-1']);
  assert.match(found['bot:b-1'], /^data:image\/png;base64,/);
});

test('an answer too large for the plugin bridge drops old history and says so', () => {
  const events = Array.from({ length: 2_000 }, (_, i) => ({ id: i, title: 'x'.repeat(200) }));
  const out = fit({ events, warnings: [] }, 100_000);
  assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 100_000);
  assert.equal(out.events[0].id, 0);
  assert.match(out.warnings[0], /shortened/);
});

test('choosing a bot leaves its own chain and its mail partners', async (t) => {
  const { ready } = await worker(t);
  const snapshot = await ready();
  const all = selectGraph(snapshot, 'day');
  const one = selectGraph(snapshot, 'day', 'bot:b-dev');
  assert.ok(all.columns.work.length > one.columns.work.length);
  assert.deepEqual(one.columns.work.map((n) => n.id), ['worker:ctx_1']);
  assert.deepEqual(one.columns.item.map((n) => n.id), ['item:i1']);
  assert.deepEqual(one.columns.bot.map((n) => [n.id, n.other]).sort(), [['bot:b-dev', false], ['bot:b-lead', true]]);
  assert.ok(one.edges.every((e) => e.kind === 'handoff' || !e.from.startsWith('bot:') || e.from === 'bot:b-dev'));
});

test('the committed plugin pages match ui/ and the manifest asks for no capability', () => {
  for (const name of ['panel.html', 'board.html']) {
    assert.equal(readFileSync(join(ROOT, 'plugin', name), 'utf8'), page(), `run npm run build (${name})`);
  }
  assert.ok(!/\ssrc="\/|href="\/styles/.test(page()));
  const manifest = JSON.parse(readFileSync(join(ROOT, 'orca-plugin.json'), 'utf8'));
  assert.equal(manifest.capabilities, undefined);
  assert.equal(manifest.contributes.events, undefined);
  assert.equal(manifest.contributes.hooks, undefined);
});
