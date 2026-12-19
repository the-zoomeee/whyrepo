import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { promisify } from 'node:util';
import { findOnPath } from './runner.js';

const execFileAsync = promisify(execFile);

/**
 * @typedef {{
 *   checkId: string,
 *   kind: 'corepack-enable' | 'install-deps' | 'create-env' | 'prisma-generate' | 'git-longpaths',
 *   label: string,
 *   commandPreview: string,
 *   run: () => Promise<{ ok: boolean, message: string }>,
 * }} SafeFixAction
 */

/**
 * Execute a strictly allow-listed fix binary cleanly without arbitrary shell evaluation.
 * @param {string} bin
 * @param {string[]} args
 * @param {string} cwd
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
async function runFixBinary(bin, args, cwd) {
  const platform = process.platform;
  try {
    if (platform === 'win32') {
      const resolved = findOnPath(bin, platform);
      const isCmd = resolved ? /\.(cmd|bat)$/i.test(resolved) : true;
      if (resolved && !isCmd) {
        await execFileAsync(resolved, args, { cwd, windowsHide: true, timeout: 120_000 });
      } else {
        const line = `"${[resolved ? `"${resolved}"` : bin, ...args].join(' ')}"`;
        await execFileAsync('cmd.exe', ['/d', '/s', '/c', line], {
          cwd,
          windowsHide: true,
          windowsVerbatimArguments: true,
          timeout: 120_000,
        });
      }
    } else {
      await execFileAsync(bin, args, { cwd, timeout: 120_000 });
    }
    return { ok: true, message: `Ran \`${bin} ${args.join(' ')}\`` };
  } catch (err) {
    const e = /** @type {Error} */ (err);
    return { ok: false, message: e.message };
  }
}

/**
 * Infer which package manager should run `install` in this repository.
 * @param {import('./types.js').DoctorReport} report
 * @returns {'npm' | 'pnpm' | 'yarn' | 'bun'}
 */
function pickPackageManager(report) {
  const lockfiles = report.repo.lockfiles;
  if (lockfiles.includes('pnpm-lock.yaml')) return 'pnpm';
  if (lockfiles.includes('yarn.lock')) return 'yarn';
  if (lockfiles.includes('bun.lock') || lockfiles.includes('bun.lockb')) return 'bun';
  return 'npm';
}

/**
 * Derive strictly allow-listed SafeFixActions from a DoctorReport.
 * Arbitrary shell strings from results or untrusted configs are NEVER executed.
 * @param {import('./types.js').DoctorReport} report
 * @returns {SafeFixAction[]}
 */
export function planSafeFixes(report) {
  /** @type {SafeFixAction[]} */
  const actions = [];
  const root = report.repo.path;
  const pm = pickPackageManager(report);

  for (const r of report.results) {
    if (r.status === 'pass' || r.status === 'skip') continue;

    if (r.id === 'package-manager' && r.status === 'fail' && (pm === 'pnpm' || pm === 'yarn')) {
      if (findOnPath('corepack')) {
        actions.push({
          checkId: r.id,
          kind: 'corepack-enable',
          label: `Enable Corepack so ${pm} is available`,
          commandPreview: 'corepack enable',
          run: () => runFixBinary('corepack', ['enable'], root),
        });
      }
    }

    if (r.id === 'dependencies') {
      actions.push({
        checkId: r.id,
        kind: 'install-deps',
        label: `Install/sync dependencies with ${pm}`,
        commandPreview: `${pm} install`,
        run: () => runFixBinary(pm, ['install'], root),
      });
    }

    if (r.id === 'env-vars' && r.details && typeof r.details === 'object') {
      const fa = /** @type {any} */ (r.details).fixAction;
      if (fa && fa.type === 'create-env-from-template' && typeof fa.templateFile === 'string') {
        const src = path.resolve(root, fa.templateFile);
        const dst = path.resolve(root, '.env');
        // Prevent path traversal and never overwrite an existing .env
        if (src.startsWith(root + path.sep) && !fs.existsSync(dst) && fs.existsSync(src)) {
          actions.push({
            checkId: r.id,
            kind: 'create-env',
            label: `Copy ${fa.templateFile} to .env (you will still need to fill in secret values)`,
            commandPreview: process.platform === 'win32' ? `copy ${fa.templateFile} .env` : `cp ${fa.templateFile} .env`,
            run: async () => {
              fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
              return { ok: true, message: `Created .env from ${fa.templateFile}` };
            },
          });
        }
      }
    }

    if (r.id === 'build-readiness:prisma') {
      actions.push({
        checkId: r.id,
        kind: 'prisma-generate',
        label: 'Generate Prisma client',
        commandPreview: 'npx prisma generate',
        run: () => runFixBinary('npx', ['prisma', 'generate'], root),
      });
    }

    if (r.id === 'platform-compat:git-longpaths' && process.platform === 'win32') {
      actions.push({
        checkId: r.id,
        kind: 'git-longpaths',
        label: 'Enable Git longpaths globally on Windows',
        commandPreview: 'git config --global core.longpaths true',
        run: () => runFixBinary('git', ['config', '--global', 'core.longpaths', 'true'], root),
      });
    }
  }

  return actions;
}

/**
 * Execute planned safe fixes (either dry-run, auto-confirmed with --yes, or prompted interactively).
 * @param {SafeFixAction[]} actions
 * @param {{
 *   dryRun?: boolean,
 *   yes?: boolean,
 *   stdout: NodeJS.WritableStream,
 *   stdin?: NodeJS.ReadableStream,
 *   promptFn?: (q: string) => Promise<boolean>,
 * }} options
 * @returns {Promise<{ applied: number, skipped: number, failed: number }>}
 */
export async function executeSafeFixes(actions, options) {
  const { stdout, dryRun = false, yes = false } = options;
  let applied = 0;
  let skipped = 0;
  let failed = 0;

  if (actions.length === 0) {
    stdout.write('No automatic safe fixes available for the remaining issues.\n');
    return { applied, skipped, failed };
  }

  if (dryRun) {
    stdout.write(`Dry run — ${actions.length} safe fix action(s) available:\n\n`);
    for (const a of actions) {
      stdout.write(`  • [${a.checkId}] ${a.label}\n    command: ${a.commandPreview}\n`);
    }
    stdout.write('\nRun `whyrepo fix` to apply interactively, or `whyrepo fix --yes` to apply all.\n');
    return { applied, skipped: actions.length, failed };
  }

  /** @type {readline.Interface | null} */
  let rl = null;
  const ask = options.promptFn ?? (async (/** @type {string} */ question) => {
    if (!rl) {
      rl = readline.createInterface({
        input: options.stdin ?? process.stdin,
        output: /** @type {any} */ (stdout),
      });
    }
    const ans = await rl.question(question);
    return /^y(es)?$/i.test(ans.trim());
  });

  try {
    for (const action of actions) {
      stdout.write(`\n[${action.checkId}] ${action.label}\n  → ${action.commandPreview}\n`);
      const confirmed = yes ? true : await ask('  Apply this fix? [y/N] ');
      if (!confirmed) {
        skipped++;
        stdout.write('  Skipped.\n');
        continue;
      }
      const res = await action.run();
      if (res.ok) {
        applied++;
        stdout.write(`  ✔ ${res.message}\n`);
      } else {
        failed++;
        stdout.write(`  ✖ Failed: ${res.message}\n`);
      }
    }
  } finally {
    if (rl) rl.close();
  }

  return { applied, skipped, failed };
}
