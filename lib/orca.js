import { spawn } from 'node:child_process';
import { accessSync, constants, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { buildArgv, buildOpenArgv } from './commands.js';
import { createReader, findReader } from './reader.js';

const MAX_OUTPUT = 16 * 1024 * 1024;

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return realpathSync(path);
  } catch {
    return null;
  }
}

// /usr/bin/orca on Linux is the GNOME screen reader, so it is never picked.
export function findOrca(env = process.env) {
  if (env.POD_WATCH_BIN) return env.POD_WATCH_BIN;
  const dirs = (env.PATH ?? '').split(delimiter).filter((dir) => isAbsolute(dir));
  const candidates = [
    ...dirs.map((dir) => join(dir, 'orca-ide')),
    '/opt/Orca/resources/bin/orca-ide',
    ...dirs.map((dir) => join(dir, 'orca')).filter((path) => path !== '/usr/bin/orca'),
  ];
  const found = candidates.find((path) => executable(path));
  if (!found) throw new Error('orca CLI not found; set POD_WATCH_BIN to its full path');
  return found;
}

// Session variables make some commands answer for the calling bot or Run only.
// The CLI is a Node program started once per read; caching its compiled code saves about a third
// of that start. The cache holds compiled code only, in the user's own cache folder.
export function cleanEnv(env = process.env) {
  const cache = isAbsolute(env.XDG_CACHE_HOME ?? '')
    ? env.XDG_CACHE_HOME
    : join(env.HOME || homedir(), '.cache');
  return {
    NODE_COMPILE_CACHE: join(cache, 'pod-watch', 'compile-cache'),
    ...Object.fromEntries(Object.entries(env).filter(
      ([key]) => !key.startsWith('ORCA_') || key === 'ORCA_USER_DATA_PATH',
    )),
  };
}

class OrcaError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function unwrap(reply) {
  if (reply?.ok === true) return reply.result;
  const code = String(reply?.error?.code ?? 'error').slice(0, 60);
  throw new OrcaError(code, String(reply?.error?.message ?? code).slice(0, 200));
}

export function createOrcaClient({ bin, timeoutMs = 20_000, env = process.env }) {
  const childEnv = cleanEnv(env);
  const running = new Set();
  const install = findReader(bin);
  const reader = install && createReader(install, { env: childEnv, timeoutMs, maxOutput: MAX_OUTPUT });

  function kill(child) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }

  function exec(argv) {
    return new Promise((resolve, reject) => {
      // detached: the launcher is a script, so a timeout has to kill its whole group.
      const child = spawn(bin, argv, {
        env: childEnv,
        shell: false,
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      running.add(child);
      const chunks = [];
      let size = 0;
      let failure = null;
      const abort = (error) => {
        failure ??= error;
        kill(child);
      };
      const timer = setTimeout(
        () => abort(new OrcaError('timeout', `no answer in ${timeoutMs} ms`)),
        timeoutMs,
      );
      child.stdout.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_OUTPUT) abort(new OrcaError('too_large', 'output over the size cap'));
        else chunks.push(chunk);
      });
      child.on('error', (error) => {
        failure ??= new OrcaError('spawn_failed', error.code ?? 'spawn failed');
      });
      child.on('close', () => {
        clearTimeout(timer);
        running.delete(child);
        if (failure) return reject(failure);
        try {
          resolve(unwrap(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
        } catch (error) {
          reject(error instanceof OrcaError ? error : new OrcaError('bad_output', 'output was not JSON'));
        }
      });
    });
  }

  async function run(command, params) {
    const argv = buildArgv(command, params);
    const reply = reader ? await reader.read(argv) : null;
    return reply ? unwrap(reply) : exec(argv);
  }

  return {
    run,
    // A click runs the CLI itself, apart from the reads.
    open: async (kind, params) => exec(buildOpenArgv(kind, params)),
    close: () => {
      reader?.close();
      running.forEach(kill);
    },
  };
}
