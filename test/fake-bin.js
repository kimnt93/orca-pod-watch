// An executable that runs the fake orca, written outside the repository: plugin directories
// refuse a repository that contains executables.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function fakeBin(dir, name = 'orca') {
  const bin = join(dir, name);
  const script = join(import.meta.dirname, 'fake-orca.js');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  return bin;
}
