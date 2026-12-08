#!/usr/bin/env node
// Stands in for the orca CLI. FAKE_LOG records each call; FAKE_HANG names a command that never answers.
import { appendFileSync } from 'node:fs';
import { scenario } from './fixtures.js';

const argv = process.argv.slice(2);
const words = argv.slice(0, argv.findIndex((a) => a.startsWith('--')));
// `bot chats open <id>` carries its id as a positional argument.
const command = words.slice(0, 3).join(' ') === 'bot chats open' ? 'bot chats open' : words.join(' ');
if (process.env.FAKE_LOG) {
  const orcaEnv = Object.keys(process.env).filter((key) => key.startsWith('ORCA_'));
  appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ argv, orcaEnv, pid: process.pid })}\n`);
}
if (process.env.FAKE_HANG === command) {
  setInterval(() => {}, 1_000);
} else {
  const all = {
    ...scenario(),
    'bot chats open': { focused: true },
    'worktree activate': { activated: true, hostWindow: 'none' },
  };
  const at = argv.indexOf('--bot');
  const perBot = at >= 0 && command !== 'bot chats open';
  const result = perBot ? all[command]?.[argv[at + 1]] : all[command];
  const reply = result
    ? { id: '1', ok: true, result }
    : { id: '1', ok: false, error: { code: 'invalid_argument', message: 'unknown' } };
  process.stdout.write(JSON.stringify(reply));
}
