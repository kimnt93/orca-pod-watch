import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const UI = new URL('../ui/', import.meta.url);
const SCRIPTS = ['web', 'app', 'dom', 'icons', 'select', 'graph', 'flow', 'timeline', 'detail'];
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  ...Object.fromEntries(SCRIPTS.map(
    (name) => [`/${name}.js`, [`${name}.js`, 'text/javascript; charset=utf-8']],
  )),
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

export function createApp({ service, tickMs = 1_000 }) {
  const assets = new Map(Object.entries(FILES).map(
    ([path, [file, type]]) => [path, { type, body: readFileSync(new URL(file, UI)) }],
  ));
  const streams = new Set();
  let ticker = null;
  let latest = null;

  function send(response, status, type, body) {
    response.writeHead(status, { ...HEADERS, 'Content-Type': type });
    response.end(body);
  }

  const json = (response, status, value) => send(
    response, status, 'application/json; charset=utf-8', JSON.stringify(value),
  );

  function publish() {
    let now;
    try {
      now = service.current();
    } catch (error) {
      // An unexpected shape from a newer Orca must not take the server down.
      console.error(`orca-monitor: cannot map CLI results (${error.name})`);
      return;
    }
    const message = now.revision === latest?.revision
      ? `event: heartbeat\ndata: ${Date.now()}\n\n`
      : `data: ${JSON.stringify(now.snapshot)}\n\n`;
    latest = now;
    streams.forEach((stream) => stream.write(message));
  }

  function stop() {
    clearInterval(ticker);
    ticker = null;
    latest = null;
    service.idle();
  }

  function stream(response) {
    if (streams.size >= MAX_STREAMS) return json(response, 503, { error: 'too many pages open' });
    response.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream' });
    response.write('retry: 3000\n\n');
    streams.add(response);
    response.on('close', () => {
      streams.delete(response);
      if (streams.size === 0) stop();
    });
    if (ticker) {
      if (latest) response.write(`data: ${JSON.stringify(latest.snapshot)}\n\n`);
    } else {
      ticker = setInterval(publish, tickMs);
      publish();
    }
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
    if (url.pathname === '/api/avatars') return json(response, 200, service.avatars());
    if (url.pathname === '/api/detail') {
      const detail = service.detail(url.searchParams.get('id'));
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
