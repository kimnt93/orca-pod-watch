// The batch reader against a fake Orca install laid out like the real one.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createCollector } from '../lib/collector.js';
import { createOrcaClient } from '../lib/orca.js';
import { findReader } from '../lib/reader.js';
import { unknown } from '../ui/select.js';
import { fakeBin } from './fake-bin.js';

const ROOT = join(import.meta.dirname, '..');

// `main` is the body of the CLI module's exported function.
function install(t, main) {
  const dir = mkdtempSync(join(tmpdir(), 'pod-watch-test-'));
  const bin = join(dir, 'resources', 'bin', 'orca-ide');
  const cli = join(dir, 'resources', 'app.asar.unpacked', 'out', 'cli');
  const log = join(dir, 'calls.jsonl');
  mkdirSync(join(dir, 'resources', 'bin'), { recursive: true });
  mkdirSync(cli, { recursive: true });
  symlinkSync(process.execPath, join(dir, 'orca-ide'));
  fakeBin(join(dir, 'resources', 'bin'), 'orca-ide');
  writeFileSync(join(cli, 'index.js'), `
    const { appendFileSync } = require('node:fs');
    exports.main = async (argv) => {
      const orcaEnv = Object.keys(process.env).filter((key) => key.startsWith('ORCA_'));
      appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, orcaEnv, reader: process.pid }) + '\\n');
      const { answer } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'test/fake-answers.js')).href)});
      ${main}
    };
  `);
  const client = createOrcaClient({
    bin,
    timeoutMs: 1_500,
    env: { PATH: process.env.PATH, HOME: dir, FAKE_LOG: log, ORCA_SESSION_ID: 'caller' },
  });
  t.after(() => {
    client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return { client, calls };
}

const PRINT = 'process.stdout.write(JSON.stringify(answer(argv)));';

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('a batch of reads shares one process, which then leaves', async (t) => {
  const { client, calls } = install(t, PRINT);
  const [bots, worktrees] = await Promise.all([client.run('bots'), client.run('worktrees')]);
  assert.ok(bots.bots.length && worktrees.worktrees.length);
  await assert.rejects(client.run('chats', { name: 'nobody' }), { code: 'invalid_argument' });
  assert.ok((await client.run('inbox')).messages, 'a failed command does not spoil the next one');
  const seen = calls();
  assert.equal(seen.length, 4);
  assert.equal(new Set(seen.map((c) => c.reader)).size, 1);
  assert.ok(seen.every((c) => c.orcaEnv.length === 0 && c.argv.slice(-3).join(' ') === '--environment local --json'));
  await sleep(1_600);
  assert.equal(alive(seen[0].reader), false);
});

test('opening runs the command itself, not the reader', async (t) => {
  const { client, calls } = install(t, PRINT);
  await client.open('chat', { chatId: '00000000-0000-4000-8000-000000000001', name: 'Ada (Lead)' });
  assert.equal(calls()[0].reader, undefined);
  assert.equal(typeof calls()[0].pid, 'number');
});

for (const [name, main] of [
  ['throws', 'throw new Error("changed internals");'],
  ['prints something else', 'process.stdout.write("usage: orca ...");'],
]) {
  test(`when the CLI module ${name}, the command is run instead`, async (t) => {
    const { client, calls } = install(t, main);
    assert.ok((await client.run('bots')).bots.length);
    assert.ok((await client.run('worktrees')).worktrees.length);
    assert.deepEqual(calls().map((c) => (c.reader ? 'reader' : 'command')), ['reader', 'command', 'command']);
  });
}

test('a hung read times out and the next one starts a fresh process', async (t) => {
  const { client, calls } = install(t, `if (argv[0] === 'bot') return new Promise(() => setInterval(() => {}, 1000)); ${PRINT}`);
  await assert.rejects(client.run('bots'), { code: 'timeout' });
  assert.ok((await client.run('worktrees')).worktrees.length);
  const [hung, next] = calls();
  assert.notEqual(hung.reader, next.reader);
  assert.equal(alive(hung.reader), false);
});

test('an installation laid out differently has no reader', () => {
  assert.equal(findReader(process.execPath), null);
  assert.equal(findReader('/no/such/orca-ide'), null);
});

test('a read that has not answered is named until it has, and marks the figures it feeds', async () => {
  const answers = new Map();
  const client = {
    run: (command, { name } = {}) => new Promise((resolve, reject) => {
      answers.set(name ? `${command}:${name}` : command, { resolve, reject });
    }),
  };
  const collector = createCollector({ client, concurrency: 99 });
  const settle = async (key, value) => {
    collector.pull();
    if (value instanceof Error) answers.get(key).reject(value);
    else answers.get(key).resolve(value);
    await sleep(5);
  };
  collector.pull();
  assert.equal(unknown(collector.raw(), ['items']), '…');
  await settle('bots', { bots: [{ name: 'Ada' }, { name: 'Bo' }] });
  await settle('items:Ada', { items: [] });
  assert.equal(unknown(collector.raw(), ['items'], 'Ada'), null);
  assert.equal(unknown(collector.raw(), ['items'], 'Bo'), '…');
  assert.equal(unknown(collector.raw(), ['items']), '…');
  await settle('items:Bo', new Error('down'));
  assert.equal(unknown(collector.raw(), ['items']), '?');
  assert.equal(unknown(collector.raw(), ['items'], 'Ada'), null);
  collector.idle();
});

test('reads that fall due soon go out with the one that is due', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const asked = [];
  const client = {
    run: async (command) => {
      asked.push(command);
      return {};
    },
  };
  const collector = createCollector({ client });
  const after = async (ms) => {
    t.mock.timers.tick(ms);
    asked.length = 0;
    collector.pull();
    await sleep(5);
    return [...asked].sort();
  };
  assert.equal((await after(0)).length, 6);
  assert.deepEqual(await after(14_000), [], 'nothing is due yet, so nothing is brought forward');
  assert.deepEqual(await after(2_000), ['worktrees']);
  assert.deepEqual(await after(20_000), ['inbox', 'worktrees']);
  collector.idle();
});
