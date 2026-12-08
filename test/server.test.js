// Runs the real server.js against test/fake-orca.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { fakeBin } from './fake-bin.js';
import { MARKUP } from './fixtures.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Written out here, apart from lib/commands.js, so a widened allowlist fails this test.
const READS = [
  /^bot list$/,
  /^bot chats --bot [^|]+ --all$/,
  /^bot work list --bot [^|]+$/,
  /^bot item list --bot [^|]+ --all --limit 100( --cursor \S+)?$/,
  /^worktree ps --limit 300$/,
  /^orchestration inbox --limit 200 --full$/,
  /^orchestration worker-list --limit 100 --full( --cursor \S+)?$/,
  /^automations list$/,
  /^automations runs --limit 100$/,
];

async function start(t, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pod-watch-test-'));
  const log = join(dir, 'calls.jsonl');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      POD_WATCH_BIN: fakeBin(dir),
      POD_WATCH_PORT: '0',
      POD_WATCH_TTL_SCALE: '0.02',
      ORCA_SESSION_ID: 'caller-session',
      ORCA_TERMINAL_HANDLE: 'caller-terminal',
      ORCA_USER_DATA_PATH: undefined,
      XDG_CACHE_HOME: join(dir, 'cache'),
      // Never the real transcripts or avatars.
      POD_WATCH_CLAUDE_DIR: join(dir, 'claude'),
      POD_WATCH_BOTS_DIR: join(dir, 'bots'),
      FAKE_LOG: log,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    child.kill('SIGTERM');
    await new Promise((resolve) => (child.exitCode === null ? child.on('exit', resolve) : resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const port = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
      if (match) resolve(Number(match[1]));
    });
    child.on('exit', () => reject(new Error('server exited')));
  });
  const calls = () => {
    try {
      return readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  return { port, calls };
}

function http(port, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

// Opens the event stream and waits for a snapshot that satisfies `ready`.
function watch(port, ready) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/api/events' }, (res) => {
      let buffer = '';
      res.on('data', (chunk) => {
        buffer += chunk;
        const parts = buffer.split('\n\n');
        buffer = parts.pop();
        for (const part of parts) {
          if (!part.startsWith('data: ')) continue;
          const snapshot = JSON.parse(part.slice(6));
          if (ready(snapshot)) {
            clearTimeout(timer);
            resolve({ snapshot, close: () => req.destroy() });
          }
        }
      });
    });
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error('no matching snapshot'));
    }, 15_000);
    req.on('error', () => {});
    req.end();
  });
}

const complete = (s) => !s.loading && s.items.length > 0 && s.workers.length > 0
  && s.events.some((e) => e.kind === 'automation') && s.events.some((e) => e.kind === 'handoff');

test('no orca call is made until a page is open, and none after it closes', async (t) => {
  const { port, calls } = await start(t);
  await http(port, '/');
  await http(port, '/app.js');
  await sleep(500);
  assert.equal(calls().length, 0);

  const page = await watch(port, complete);
  const first = calls().length;
  await sleep(600);
  assert.ok(calls().length > first, 'polls while open');
  page.close();
  await sleep(700);
  const settled = calls().length;
  await sleep(1_000);
  assert.equal(calls().length, settled);
});

test('every call is an allowlisted read, with a clean environment and all bots', async (t) => {
  const { port, calls } = await start(t);
  const page = await watch(port, complete);
  page.close();
  assert.deepEqual(page.snapshot.bots.map((b) => b.name), ['Ada (Lead)', 'Linus (Developer)', '--all']);
  assert.ok(calls().length > 8);
  for (const { argv, orcaEnv } of calls()) {
    assert.deepEqual(argv.slice(-3), ['--environment', 'local', '--json']);
    const line = argv.slice(0, -3);
    assert.ok(READS.some((read) => read.test(line.join(' '))), `unexpected call: ${line.join(' ')}`);
    const bot = line.indexOf('--bot');
    if (bot >= 0) assert.ok(!line[bot + 1].startsWith('-'), 'a flag-like name was passed');
    assert.deepEqual(orcaEnv, []);
  }
});

test('binds loopback only and rejects other Host headers', async (t) => {
  const { port, calls } = await start(t);
  for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', `0.0.0.0:${port}`]) {
    for (const path of ['/', '/api/events', '/api/detail?id=x']) {
      assert.equal((await http(port, path, { headers: { host } })).status, 403, `${host} ${path}`);
    }
  }
  assert.equal((await http(port, '/', { headers: { host: `localhost:${port}` } })).status, 200);
  const noHost = await new Promise((resolve, reject) => {
    let reply = '';
    const socket = connect({ host: '127.0.0.1', port }, () => socket.write('GET / HTTP/1.0\r\n\r\n'));
    socket.on('data', (chunk) => { reply += chunk; });
    socket.on('end', () => resolve(reply));
    socket.on('error', reject);
  });
  assert.match(noHost, /^HTTP\/1\.1 403/);
  await assert.rejects(new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.2', port }, () => { socket.end(); resolve(); });
    socket.on('error', reject);
  }));
  assert.equal(calls().length, 0);
});

test('only GET is served, and another site cannot start polling', async (t) => {
  const { port, calls } = await start(t);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    for (const path of ['/', '/api/events', '/api/detail?id=x']) {
      assert.equal((await http(port, path, { method })).status, 405, `${method} ${path}`);
    }
  }
  const cross = [
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    { origin: 'http://evil.example' },
  ];
  for (const headers of cross) {
    assert.equal((await http(port, '/api/events', { headers })).status, 403);
  }
  assert.equal((await http(port, '/../server.js')).status, 404);
  assert.equal((await http(port, '/server.js')).status, 404);
  assert.equal(calls().length, 0);
});

test('sends a restrictive policy and no outbound references', async (t) => {
  const { port } = await start(t);
  const page = await http(port, '/');
  const policy = page.headers['content-security-policy'];
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /script-src 'self'(;|$)/);
  assert.ok(!/unsafe-|https?:|\*/.test(policy));
  const files = [
    ...readdirSync(join(ROOT, 'ui')).map((f) => `ui/${f}`), 'plugin/panel.html', 'plugin/board.html',
  ];
  for (const file of files) {
    const source = readFileSync(join(ROOT, file), 'utf8');
    const urls = source.match(/https?:\/\/[^'"\s)]+/g) ?? [];
    assert.deepEqual(urls.filter((u) => u !== 'http://www.w3.org/2000/svg'), [], file);
  }
});

// Enough of a DOM to run detail.js; any HTML-parsing entry point throws.
function stubDocument() {
  const element = (tag) => {
    const node = {
      tag, attrs: {}, children: [], textContent: '', hidden: false, scrollTop: 0,
      setAttribute(name, value) { this.attrs[name] = value; },
      addEventListener() {},
      append(...more) { this.children.push(...more.map((m) => (typeof m === 'string' ? { textContent: m } : m))); },
      // As in a browser, anything that is not a node is added as its text.
      replaceChildren(...more) {
        this.children = more.map((m) => (m && typeof m === 'object' ? m : { textContent: String(m) }));
      },
    };
    for (const name of ['innerHTML', 'outerHTML']) {
      Object.defineProperty(node, name, { set() { throw new Error(`${name} used`); } });
    }
    return node;
  };
  return { createElement: element, createElementNS: (_, tag) => element(tag) };
}

const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];

test('HTML in chat text stays text', async (t) => {
  const { port } = await start(t);
  const page = await watch(port, complete);
  const response = await http(port, `/api/detail?id=${encodeURIComponent('bot:b-lead')}`);
  assert.match(response.headers['content-type'], /^application\/json/);
  const mail = await http(port, `/api/detail?id=${encodeURIComponent('mail:m1')}`);
  page.close();
  assert.equal(JSON.parse(mail.body).lastAnswer, MARKUP);

  const realDocument = globalThis.document;
  globalThis.document = stubDocument();
  t.after(() => { globalThis.document = realDocument; });
  const { createDetail } = await import('../ui/detail.js');
  const root = globalThis.document.createElement('aside');
  const transport = { detail: async () => JSON.parse(mail.body), open: null, openUrl: null };
  createDetail(root, { transport, onSelect() {}, onClose() {}, face: () => null })
    .open('mail:m1', page.snapshot);
  await sleep(20);
  const nodes = walk(root);
  assert.ok(nodes.some((n) => n.textContent === MARKUP), 'markup is shown verbatim');
  assert.ok(!nodes.some((n) => n.tag === 'img' || n.tag === 'script'));
  assert.ok(!nodes.some((n) => n.textContent === 'null'), 'an absent part leaves no text behind');
  for (const file of readdirSync(join(ROOT, 'ui')).filter((f) => f.endsWith('.js'))) {
    const source = readFileSync(join(ROOT, 'ui', file), 'utf8');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(source), file);
  }
});

test('a hung command is killed and the rest is still served', async (t) => {
  const { port, calls } = await start(t, {
    FAKE_HANG: 'orchestration inbox', POD_WATCH_TIMEOUT_MS: '600',
  });
  const page = await watch(port, (s) => s.bots.length > 0 && s.workers.length > 0
    && s.sources.some((x) => x.key === 'inbox' && x.error?.code === 'timeout'));
  page.close();
  await sleep(1_200);
  const hung = calls().filter((c) => c.argv[1] === 'inbox');
  assert.ok(hung.length > 0);
  for (const { pid } of hung) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
