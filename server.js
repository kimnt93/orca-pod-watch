// The same dashboard in a browser, for use outside Orca. GET only: it cannot open anything.
import './lib/lean.js';
import { createApp } from './lib/http.js';
import { createService } from './lib/service.js';

const port = Number(process.env.ORCA_MONITOR_PORT ?? 4777);
const ttlScale = Number(process.env.ORCA_MONITOR_TTL_SCALE ?? 1);
const service = createService();
const server = createApp({ service, tickMs: Math.max(20, 1_000 * ttlScale) });

server.on('error', (error) => {
  console.error(`orca-monitor: cannot listen on 127.0.0.1:${port} (${error.code})`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`orca-monitor: http://127.0.0.1:${server.address().port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    service.close();
    server.closeAllConnections();
    server.close(() => process.exit(0));
  });
}
