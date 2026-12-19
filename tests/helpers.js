import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Create a temporary fixture repository directory from a map of relative path -> contents.
 * @param {Record<string, string>} files
 * @returns {{ dir: string, cleanup: () => void }}
 */
export function makeFixtureRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whyrepo-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * Build a deterministic mock SafeRunner for unit tests.
 * @param {{
 *   commands?: Record<string, { ok: boolean, stdout?: string, stderr?: string, exitCode?: number }>,
 *   pathBins?: Record<string, string>,
 *   busyPorts?: Record<number, string | true>,
 * }} [spec]
 * @returns {import('../src/types.js').SafeRunner}
 */
export function makeMockRunner(spec = {}) {
  const commands = spec.commands ?? {};
  const pathBins = spec.pathBins ?? {};
  const busyPorts = spec.busyPorts ?? {};

  return {
    async run(cmd, args = []) {
      const key = [cmd, ...args].join(' ').trim();
      const hit = commands[key];
      if (!hit) {
        return { ok: false, stdout: '', stderr: '', exitCode: 127, command: key, error: `${cmd} not found` };
      }
      return {
        ok: hit.ok,
        stdout: hit.stdout ?? '',
        stderr: hit.stderr ?? '',
        exitCode: hit.exitCode ?? (hit.ok ? 0 : 1),
        command: key,
      };
    },
    findOnPath(name) {
      return pathBins[name] ?? null;
    },
    async checkPort(port) {
      const entry = busyPorts[port];
      if (!entry) return { inUse: false };
      return { inUse: true, owner: typeof entry === 'string' ? entry : undefined };
    },
  };
}
