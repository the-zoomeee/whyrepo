import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Strict allow-list of safe, read-only commands that whyrepo is permitted to execute.
 * Repo scripts, package binaries, and unknown executables are NEVER executed.
 * @type {Map<string, string[]>}
 */
export const ALLOWED_COMMANDS = new Map([
  ['node', ['--version', '-v']],
  ['npm', ['--version', '-v']],
  ['pnpm', ['--version', '-v']],
  ['yarn', ['--version', '-v']],
  ['bun', ['--version', '-v']],
  ['corepack', ['--version', '-v']],
  ['docker', ['--version', 'info', 'compose version']],
  ['docker-compose', ['--version', 'version']],
  ['podman', ['--version', 'info']],
  ['git', ['--version', 'config --get core.longpaths', 'config --get core.autocrlf']],
  ['python', ['--version', '-V']],
  ['python3', ['--version', '-V']],
  ['uv', ['--version']],
  ['poetry', ['--version']],
  ['go', ['version']],
  ['rustc', ['--version']],
  ['cargo', ['--version']],
  ['javac', ['--version']],
  ['dotnet', ['--version']],
  ['ruby', ['--version']],
  ['php', ['--version']],
  ['nvm', ['--version']],
  ['fnm', ['--version']],
  ['volta', ['--version']],
  ['asdf', ['--version']],
  ['mise', ['--version']],
]);

/**
 * Normalize a command name for allow-list matching (strip .exe/.cmd/.bat suffixes).
 * @param {string} cmd
 * @returns {string}
 */
function normalizeCmdName(cmd) {
  return path.basename(cmd).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
}

/**
 * Verify a command + args pair is on the read-only allow-list.
 * @param {string} cmd
 * @param {string[]} args
 * @returns {boolean}
 */
export function isCommandAllowed(cmd, args = []) {
  const base = normalizeCmdName(cmd);
  const allowedArgs = ALLOWED_COMMANDS.get(base);
  if (!allowedArgs) return false;
  const joined = args.join(' ').trim();
  return allowedArgs.includes(joined);
}

/**
 * Find an executable on the system PATH purely via filesystem inspection (never executes it).
 * @param {string} name
 * @param {NodeJS.Platform} [platform]
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | null}
 */
export function findOnPath(name, platform = process.platform, env = process.env) {
  if (!name || typeof name !== 'string') return null;
  const pathValue = env.PATH || env.Path || '';
  if (!pathValue) return null;

  const sep = platform === 'win32' ? ';' : ':';
  const dirs = pathValue.split(sep).filter(Boolean);
  const extensions = platform === 'win32'
    ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : [''];

  const hasExt = platform === 'win32' && /\.[a-z0-9]+$/i.test(name);

  for (const dir of dirs) {
    const cleanDir = dir.replace(/^"|"$/g, '');
    if (hasExt) {
      const candidate = path.join(cleanDir, name);
      if (isExecutableFile(candidate, platform)) return candidate;
      continue;
    }
    for (const ext of extensions) {
      const candidate = path.join(cleanDir, name + ext);
      if (isExecutableFile(candidate, platform)) return candidate;
      if (platform === 'win32') {
        const lower = path.join(cleanDir, name + ext.toLowerCase());
        if (lower !== candidate && isExecutableFile(lower, platform)) return lower;
      }
    }
  }
  return null;
}

/**
 * @param {string} filePath
 * @param {NodeJS.Platform} platform
 * @returns {boolean}
 */
function isExecutableFile(filePath, platform) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Execute an allow-listed command with timeout and shell safety.
 * @param {string} cmd
 * @param {string[]} [args]
 * @param {{ timeoutMs?: number, cwd?: string, platform?: NodeJS.Platform }} [options]
 * @returns {Promise<import('./types.js').CommandResult>}
 */
export async function runSafeCommand(cmd, args = [], options = {}) {
  const commandLabel = [cmd, ...args].join(' ').trim();
  if (!isCommandAllowed(cmd, args)) {
    throw new Error(`Refusing to execute non-allow-listed command: "${commandLabel}"`);
  }

  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? 5000;

  // On Windows, .cmd/.bat shims (like npm, pnpm, yarn) cannot be run directly with execFile
  // unless shell is true. We resolve from PATH first to be explicit and still enforce the allow-list.
  const execTarget = normalizeCmdName(cmd);

  try {
    let stdout = '';
    let stderr = '';

    if (platform === 'win32') {
      const resolved = findOnPath(execTarget, platform);
      const isCmdShim = resolved ? /\.(cmd|bat)$/i.test(resolved) : true;
      if (resolved && !isCmdShim) {
        const res = await execFileAsync(resolved, args, {
          cwd: options.cwd,
          timeout: timeoutMs,
          windowsHide: true,
          shell: false,
          maxBuffer: 1024 * 1024,
        });
        stdout = String(res.stdout ?? '');
        stderr = String(res.stderr ?? '');
      } else {
        // Avoid Node DEP0190 warning (args + shell: true) while keeping strictly allow-listed input
        // cmd.exe /d /s /c strips the outermost quotes when parsing a quoted command line
        const safeLine = `"${[resolved ? `"${resolved}"` : execTarget, ...args].join(' ')}"`;
        const res = await execFileAsync('cmd.exe', ['/d', '/s', '/c', safeLine], {
          cwd: options.cwd,
          timeout: timeoutMs,
          windowsHide: true,
          windowsVerbatimArguments: true,
          maxBuffer: 1024 * 1024,
        });
        stdout = String(res.stdout ?? '');
        stderr = String(res.stderr ?? '');
      }
    } else {
      const res = await execFileAsync(execTarget, args, {
        cwd: options.cwd,
        timeout: timeoutMs,
        windowsHide: true,
        shell: false,
        maxBuffer: 1024 * 1024,
      });
      stdout = String(res.stdout ?? '');
      stderr = String(res.stderr ?? '');
    }

    return {
      ok: true,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      exitCode: 0,
      command: commandLabel,
    };
  } catch (err) {
    const e = /** @type {NodeJS.ErrnoException & { stdout?: string, stderr?: string, code?: number | string }} */ (err);
    return {
      ok: false,
      stdout: String(e.stdout ?? '').trim(),
      stderr: String(e.stderr ?? '').trim(),
      exitCode: typeof e.code === 'number' ? e.code : null,
      command: commandLabel,
      error: e.code === 'ENOENT' ? `${execTarget} not found` : e.message,
    };
  }
}

/**
 * Attempt to identify the process listening on a given local TCP port.
 * Uses only read-only OS inspection utilities. Returns undefined if unavailable or denied.
 * @param {number} port
 * @param {NodeJS.Platform} [platform]
 * @returns {Promise<string | undefined>}
 */
export async function lookupPortOwner(port, platform = process.platform) {
  try {
    if (platform === 'win32') {
      const { stdout } = await execFileAsync('netstat', ['-ano', '-p', 'TCP'], {
        timeout: 3000,
        windowsHide: true,
      });
      const lines = stdout.split(/\r?\n/);
      const portToken = `:${port}`;
      for (const line of lines) {
        if (!line.includes('LISTENING')) continue;
        const cols = line.trim().split(/\s+/);
        if (cols.length >= 5 && cols[1].endsWith(portToken)) {
          const pid = cols[4];
          if (/^\d+$/.test(pid) && pid !== '0') {
            try {
              const { stdout: taskOut } = await execFileAsync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
                timeout: 2500,
                windowsHide: true,
              });
              const nameMatch = /^"([^"]+)"/.exec(taskOut.trim());
              if (nameMatch) return `${nameMatch[1]} (PID ${pid})`;
            } catch {
              // ignore tasklist lookup error
            }
            return `PID ${pid}`;
          }
        }
      }
      return undefined;
    }

    if (platform === 'darwin' || platform === 'linux') {
      try {
        const { stdout } = await execFileAsync('lsof', ['-iTCP:' + port, '-sTCP:LISTEN', '-n', '-P'], {
          timeout: 3000,
        });
        const lines = stdout.trim().split(/\r?\n/);
        if (lines.length >= 2) {
          const cols = lines[1].trim().split(/\s+/);
          if (cols.length >= 2) return `${cols[0]} (PID ${cols[1]})`;
        }
      } catch {
        // Fallback to ss on Linux
        if (platform === 'linux') {
          const { stdout } = await execFileAsync('ss', ['-tlnp'], { timeout: 3000 });
          const re = new RegExp(`:${port}\\b.*users:\\(\\("([^"]+)",pid=(\\d+)`);
          const match = re.exec(stdout);
          if (match) return `${match[1]} (PID ${match[2]})`;
        }
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Probe whether a local TCP port is already in use by attempting a brief loopback bind.
 * @param {number} port
 * @param {string} [host]
 * @param {NodeJS.Platform} [platform]
 * @returns {Promise<{ inUse: boolean, owner?: string }>}
 */
export async function checkPortAvailability(port, host = '127.0.0.1', platform = process.platform) {
  const tryBind = (/** @type {string} */ addr) =>
    new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', (/** @type {NodeJS.ErrnoException} */ err) => {
        if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
          resolve(true);
        } else {
          // e.g. EADDRNOTAVAIL for IPv6 when disabled
          resolve(false);
        }
      });
      server.once('listening', () => {
        server.close(() => resolve(false));
      });
      try {
        server.listen({ port, host: addr, exclusive: true });
      } catch {
        resolve(false);
      }
    });

  const busyV4 = await tryBind(host);
  const busyV6 = !busyV4 && host === '127.0.0.1' ? await tryBind('::1') : false;

  if (!busyV4 && !busyV6) {
    return { inUse: false };
  }

  const owner = await lookupPortOwner(port, platform);
  return { inUse: true, owner };
}

/**
 * Create the default real SafeRunner bound to the host OS.
 * @param {NodeJS.Platform} [platform]
 * @param {Record<string, string | undefined>} [env]
 * @returns {import('./types.js').SafeRunner}
 */
export function createSafeRunner(platform = process.platform, env = process.env) {
  return {
    run: (cmd, args = [], options = {}) => runSafeCommand(cmd, args, { ...options, platform }),
    findOnPath: (name) => findOnPath(name, platform, env),
    checkPort: (port, host) => checkPortAvailability(port, host, platform),
  };
}
