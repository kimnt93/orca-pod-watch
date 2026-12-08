// What the fake orca answers, shared by the fake command and the fake CLI module.
import { scenario } from './fixtures.js';

export function wordsOf(argv) {
  const words = argv.slice(0, argv.findIndex((a) => a.startsWith('--')));
  // `bot chats open <id>` carries its id as a positional argument.
  return words.slice(0, 3).join(' ') === 'bot chats open' ? 'bot chats open' : words.join(' ');
}

export function answer(argv) {
  const command = wordsOf(argv);
  const all = {
    ...scenario(),
    'bot chats open': { focused: true },
    'worktree activate': { activated: true, hostWindow: 'none' },
  };
  const at = argv.indexOf('--bot');
  const perBot = at >= 0 && command !== 'bot chats open';
  const result = perBot ? all[command]?.[argv[at + 1]] : all[command];
  return result
    ? { id: '1', ok: true, result }
    : { id: '1', ok: false, error: { code: 'invalid_argument', message: 'unknown' } };
}
