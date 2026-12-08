// The standalone page: an event stream from the local server. It cannot open anything in Orca.
import { createApp } from './app.js';

async function get(path) {
  const response = await fetch(path);
  return response.ok ? response.json() : null;
}

createApp({
  watch({ snapshot, alive, lost }) {
    const stream = new EventSource('/api/events');
    stream.onmessage = (event) => {
      alive();
      snapshot(JSON.parse(event.data));
    };
    stream.addEventListener('heartbeat', alive);
    stream.onerror = lost;
    return () => stream.close();
  },
  detail: (id) => get(`/api/detail?id=${encodeURIComponent(id)}`),
  avatars: async () => (await get('/api/avatars')) ?? {},
  open: null,
  openUrl: null,
});
