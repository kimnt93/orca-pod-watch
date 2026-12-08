// The Orca plugin frame: it asks the plugin's worker, which is the only way out of the frame.
import { createApp } from './app.js';

const { orca } = window;
const ask = async (name, input) => (await orca.plugin.request(name, input, { timeoutMs: 30_000 }));

// A custom editor frame must take its document; its content is not used.
orca.document?.onDidChange(() => {});

createApp({
  watch({ snapshot, alive, lost }) {
    let revision = null;
    let timer = null;
    let stopped = false;
    let loading = true;
    async function poll() {
      try {
        const answer = await ask('snapshot', { revision });
        if (stopped) return;
        alive();
        if (answer.snapshot) {
          revision = answer.revision;
          loading = answer.snapshot.pending.length > 0 || !answer.snapshot.usage.scanned;
          snapshot(answer.snapshot);
        }
      } catch {
        if (!stopped) lost();
      }
      if (!stopped) timer = setTimeout(poll, loading ? 1_500 : 5_000);
    }
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  },
  detail: (id) => ask('detail', { id }),
  avatars: () => ask('avatars', {}),
  open: (id) => ask('open', { id }),
  openUrl: orca.shell ? (url) => orca.shell.openExternal(url) : null,
});
