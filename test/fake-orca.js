// Stands in for the orca CLI. FAKE_LOG records each call; FAKE_HANG names a command that never answers.
import { appendFileSync } from 'node:fs';
import { answer, wordsOf } from './fake-answers.js';

const argv = process.argv.slice(2);
if (process.env.FAKE_LOG) {
  const orcaEnv = Object.keys(process.env).filter((key) => key.startsWith('ORCA_'));
  appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ argv, orcaEnv, pid: process.pid })}\n`);
}
if (process.env.FAKE_HANG === wordsOf(argv)) {
  setInterval(() => {}, 1_000);
} else {
  process.stdout.write(JSON.stringify(answer(argv)));
}
