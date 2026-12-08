import { createCollector } from './lib/collector.js';
import { createApp } from './lib/http.js';
import { createOrcaClient, findOrca } from './lib/orca.js';

const port = Number(process.env.ORCA_MONITOR_PORT ?? 4777);
const client = createOrcaClient({
  bin: findOrca(),
  timeoutMs: Number(process.env.ORCA_MONITOR_TIMEOUT_MS ?? 20_000),
});
const ttlScale = Number(process.env.ORCA_MONITOR_TTL_SCALE ?? 1);
const collector = createCollector({ client, ttlScale, tickMs: Math.max(20, 1_000 * ttlScale) });
const server = createApp({ collector });

server.on('error', (error) => {
  console.error(`orca-monitor: cannot listen on 127.0.0.1:${port} (${error.code})`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`orca-monitor: http://127.0.0.1:${server.address().port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    collector.stop();
    client.close();
    server.closeAllConnections();
    server.close(() => process.exit(0));
  });
}
