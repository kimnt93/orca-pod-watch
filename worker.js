// The plugin's worker. It starts when a panel asks, and does nothing between requests.
import './lib/lean.js';
import { createService } from './lib/service.js';

let service = null;

export default function activate(orca) {
  const get = () => (service ??= createService());
  orca.panels.handle('snapshot', ({ revision } = {}) => {
    const now = get().current();
    return now.revision === revision ? { revision } : now;
  });
  orca.panels.handle('detail', ({ id } = {}) => get().detail(String(id)));
  orca.panels.handle('avatars', () => get().avatars());
  orca.panels.handle('open', ({ id } = {}) => get().open(String(id)));
}

export function deactivate() {
  service?.close();
  service = null;
}
