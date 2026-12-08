// Our own line drawings, one per harness. Nothing is fetched and no vendor logo is copied.
import { s } from './dom.js';

const PATHS = {
  claude: 'M8 1.5v13M1.5 8h13M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2',
  codex: 'M8 1.5l5.6 3.2v6.6L8 14.5l-5.6-3.2V4.7zM6 5.8L8.7 8 6 10.2',
  antigravity: 'M8 10V2M4.7 5.3L8 2l3.3 3.3M2.5 13.8c3.4-2.4 7.6-2.4 11 0',
  omp: 'M2.5 4.5h11M6 4.5V13M10.5 4.5v6.3c0 1.8 1.2 2.4 2.5 1.6',
  gemini: 'M8 1.5C8.8 5.4 10.6 7.2 14.5 8 10.6 8.8 8.8 10.6 8 14.5 7.2 10.6 5.4 8.8 1.5 8 5.4 7.2 7.2 5.4 8 1.5z',
  other: 'M2 3h12v10H2zM4.5 6l2 2-2 2M8.5 10.5h3',
};

export const harnessPath = (name) => PATHS[name] ?? PATHS.other;

export function harnessIcon(name) {
  return s('svg', { viewBox: '0 0 16 16', class: `harness h-${PATHS[name] ? name : 'other'}`, role: 'img' },
    s('title', { text: `harness: ${name ?? 'unknown'}` }),
    s('path', { d: harnessPath(name) }));
}
