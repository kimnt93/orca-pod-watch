import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { buildSnapshot } from './model.js';

const PUBLIC = new URL('../public/', import.meta.url);
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/dom.js': ['dom.js', 'text/javascript; charset=utf-8'],
  '/graph.js': ['graph.js', 'text/javascript; charset=utf-8'],
  '/timeline.js': ['timeline.js', 'text/javascript; charset=utf-8'],
  '/detail.js': ['detail.js', 'text/javascript; charset=utf-8'],
};

const HEADERS = {
  'Content-Security-Policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'",
    "img-src 'self' data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

const MAX_STREAMS = 8;

export function createApp({ collector }) {
  const assets = new Map(Object.entries(FILES).map(
    ([path, [file, type]]) => [path, { type, body: readFileSync(new URL(file, PUBLIC)) }],
  ));
  const streams = new Set();
  let model = null;
  let sent = '';
  let unsubscribe = null;

  function send(response, status, type, body) {
    response.writeHead(status, { ...HEADERS, 'Content-Type': type });
    response.end(body);
  }

  const json = (response, status, value) => send(
    response, status, 'application/json; charset=utf-8', JSON.stringify(value),
  );

  function publish() {
    try {
      model = buildSnapshot(collector.raw());
    } catch (error) {
      // An unexpected shape from a newer Orca must not take the server down.
      console.error(`orca-monitor: cannot map CLI results (${error.name})`);
      return;
    }
    // Source timestamps move on every poll; only a change in what is drawn is pushed.
    const { sources, ...drawn } = model.snapshot;
    const next = JSON.stringify([drawn, sources.map((s) => s.error?.code ?? null)]);
    const message = next === sent
      ? `event: heartbeat\ndata: ${Date.now()}\n\n`
      : `data: ${JSON.stringify(model.snapshot)}\n\n`;
    sent = next;
    streams.forEach((stream) => stream.write(message));
  }

  function stream(response) {
    if (streams.size >= MAX_STREAMS) return json(response, 503, { error: 'too many pages open' });
    response.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream' });
    response.write('retry: 3000\n\n');
    streams.add(response);
    response.on('close', () => {
      streams.delete(response);
      if (streams.size === 0) {
        unsubscribe?.();
        unsubscribe = null;
      }
    });
    if (!unsubscribe) {
      sent = '';
      unsubscribe = collector.subscribe(publish);
    }
    if (model) response.write(`data: ${JSON.stringify(model.snapshot)}\n\n`);
  }

  function handle(request, response) {
    const { port } = server.address();
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const host = request.headers.host;
    if (!hosts.includes(host)) return json(response, 403, { error: 'host not allowed' });
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      return json(response, 405, { error: 'read-only server' });
    }
    if (!request.url.startsWith('/')) return json(response, 400, { error: 'bad request' });
    const url = new URL(`http://${host}${request.url}`);
    if (url.pathname.startsWith('/api/')) {
      // Another site's page must not be able to start polling or read data.
      const site = request.headers['sec-fetch-site'];
      const origin = request.headers.origin;
      if ((site && site !== 'same-origin' && site !== 'none')
        || (origin && origin !== `http://${host}`)) {
        return json(response, 403, { error: 'cross-site request' });
      }
    }
    if (url.pathname === '/api/events') return stream(response);
    if (url.pathname === '/api/detail') {
      const detail = model?.details.get(url.searchParams.get('id'));
      return detail ? json(response, 200, detail) : json(response, 404, { error: 'unknown id' });
    }
    const asset = assets.get(url.pathname);
    return asset
      ? send(response, 200, asset.type, asset.body)
      : json(response, 404, { error: 'not found' });
  }

  const server = createServer(handle);
  return server;
}
