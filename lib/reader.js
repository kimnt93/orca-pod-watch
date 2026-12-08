// One short-lived process that answers a batch of reads with a single load of Orca's CLI, since
// starting the CLI once per read was most of this tool's cost. It relies on the installed layout
// and the CLI's exported main(), so any surprise is answered with null: run the CLI itself.
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('reader-child.cjs', import.meta.url));
// Long enough to span a batch, short enough that nothing stays in memory between batches.
const LINGER = 1_000;

const failure = (code, message) => Object.assign(new Error(message), { code });

// <app>/resources/bin/orca-ide is a script that runs <app>/orca-ide as Node on this entry file.
export function findReader(bin) {
  let launcher;
  try {
    launcher = realpathSync(bin);
  } catch {
    return null;
  }
  const resources = dirname(dirname(launcher));
  const runtime = join(dirname(resources), 'orca-ide');
  const cli = join(resources, 'app.asar.unpacked', 'out', 'cli', 'index.js');
  const installed = basename(dirname(launcher)) === 'bin' && existsSync(runtime) && existsSync(cli);
  return installed ? { runtime, cli } : null;
}

export function createReader({ runtime, cli }, { env, timeoutMs, maxOutput }) {
  // The launcher script drops these two before it starts the CLI.
  const { NODE_OPTIONS, NODE_REPL_EXTERNAL_MODULE, ...rest } = env;
  const childEnv = { ...rest, ELECTRON_RUN_AS_NODE: '1' };
  let child = null;
  let linger = null;
  let waiting = null;
  let broken = false;
  let closed = false;
  let queue = Promise.resolve();

  function drop(how) {
    clearTimeout(linger);
    const old = child;
    child = null;
    how(old);
  }
  const kill = () => drop((old) => old?.kill('SIGKILL'));
  // A clean exit lets Node save its compiled code for the next batch.
  const retire = () => drop((old) => old?.connected && old.disconnect());

  function start() {
    const own = spawn(runtime, ['--optimize-for-size', '--max-semi-space-size=2', CHILD, cli], {
      env: childEnv, shell: false, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const gone = () => {
      if (child !== own) return;
      child = null;
      waiting?.(null);
    };
    own.on('message', (message) => child === own && waiting?.(message));
    own.on('error', gone);
    own.on('close', gone);
    child = own;
  }

  function ask(argv) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(failure('closed', 'reader closed'));
      if (broken) return resolve(null);
      clearTimeout(linger);
      if (!child) start();
      const done = () => {
        clearTimeout(timer);
        waiting = null;
      };
      const timer = setTimeout(() => {
        done();
        kill();
        reject(failure('timeout', `no answer in ${timeoutMs} ms`));
      }, timeoutMs);
      waiting = (message) => {
        done();
        if (closed) return reject(failure('closed', 'reader closed'));
        if (message?.output?.length > maxOutput) {
          kill();
          return reject(failure('too_large', 'output over the size cap'));
        }
        let reply;
        try {
          reply = JSON.parse(message.output);
        } catch {
          broken = true;
          kill();
          return resolve(null);
        }
        linger = setTimeout(retire, LINGER);
        return resolve(reply);
      };
      return child.send(argv, (error) => error && waiting?.(null));
    });
  }

  return {
    read(argv) {
      const answer = queue.then(() => ask(argv));
      queue = answer.catch(() => {});
      return answer;
    },
    close() {
      closed = true;
      const pending = waiting;
      kill();
      pending?.(null);
    },
  };
}
