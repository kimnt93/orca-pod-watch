#!/usr/bin/env node
// Stands in for the orca CLI. FAKE_LOG records each call; FAKE_HANG names a command that never answers.
import { appendFileSync } from 'node:fs';
import { scenario } from './fixtures.js';

const argv = process.argv.slice(2);
const command = argv.slice(0, argv.findIndex((a) => a.startsWith('--'))).join(' ');
if (process.env.FAKE_LOG) {
  const orcaEnv = Object.keys(process.env).filter((key) => key.startsWith('ORCA_'));
  appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ argv, orcaEnv, pid: process.pid })}\n`);
}
if (process.env.FAKE_HANG === command) {
  setInterval(() => {}, 1_000);
} else {
  const all = scenario();
  const at = argv.indexOf('--bot');
  const result = at < 0 ? all[command] : all[command]?.[argv[at + 1]];
  const reply = result
    ? { id: '1', ok: true, result }
    : { id: '1', ok: false, error: { code: 'invalid_argument', message: 'unknown' } };
  process.stdout.write(JSON.stringify(reply));
}
