import { satisfiesRange } from '../semver.js';

/** @type {import('../types.js').CheckPlugin} */
export const monorepoCheck = {
  id: 'monorepo-workspaces',
  title: 'Monorepo workspaces',
  category: 'runtime',
  description: 'Checks workspace packages in monorepos for Node engine mismatches against your active Node version.',
  whatItChecks: [
    'Discovers workspace packages from package.json#workspaces and pnpm-workspace.yaml.',
    'Checks each workspace package.json#engines.node against your active Node version.',
  ],
  detect(repo) {
    return repo.workspaces.length > 0;
  },
  async run(ctx) {
    const { repo, nodeVersion } = ctx;
    const current = nodeVersion.replace(/^v/, '');
    /** @type {Array<{ name: string, relPath: string, spec: string }>} */
    const mismatches = [];
    let pinnedCount = 0;

    for (const ws of repo.workspaces) {
      const spec = /** @type {any} */ (ws.packageJson?.engines)?.node;
      if (typeof spec !== 'string' || !spec.trim()) continue;
      pinnedCount++;
      if (satisfiesRange(current, spec.trim()) === false) {
        mismatches.push({ name: ws.name, relPath: ws.relPath, spec: spec.trim() });
      }
    }

    if (mismatches.length > 0) {
      return {
        status: 'fail',
        message: `${mismatches.length} workspace(s) incompatible with Node ${current}: ${mismatches.slice(0, 3).map((m) => `${m.name} (${m.spec})`).join(', ')}`,
        evidence: mismatches.slice(0, 8).map((m) => ({
          file: `${m.relPath}/package.json`,
          detail: `engines.node: ${m.spec}`,
        })),
        fix: `Switch to a Node version matching all workspace engines requirements`,
        explain:
          `In a monorepo, individual packages can pin stricter Node versions than the root package.json.`,
        details: { workspaces: repo.workspaces.length, mismatches },
      };
    }

    return {
      status: 'pass',
      message: `${repo.workspaces.length} workspace package${repo.workspaces.length === 1 ? '' : 's'} checked${pinnedCount > 0 ? ` (${pinnedCount} with engines.node match)` : ''}`,
      evidence: repo.workspaces.slice(0, 5).map((w) => ({ file: `${w.relPath}/package.json` })),
      details: { workspaces: repo.workspaces.length, pinnedCount },
    };
  },
};

/** @type {import('../types.js').CheckPlugin} */
export const gitCheck = {
  id: 'git',
  title: 'Git',
  category: 'tools',
  description: 'Verifies git is installed when the directory is a git repository.',
  whatItChecks: [
    'Checks whether .git exists in the repo root.',
    'Runs allow-listed `git --version` to verify git is available on PATH.',
  ],
  detect(repo) {
    return repo.exists('.git');
  },
  async run(ctx) {
    const res = await ctx.runner.run('git', ['--version']);
    if (!res.ok) {
      const fix = ctx.repo.platform === 'darwin'
        ? 'brew install git'
        : ctx.repo.platform === 'win32'
          ? 'winget install Git.Git'
          : 'sudo apt install git';
      return {
        status: 'fail',
        message: 'git not found (directory is a git repository)',
        evidence: [{ file: '.git' }],
        fix,
      };
    }
    const ver = res.stdout.replace(/^git version\s+/i, '').trim();
    return {
      status: 'pass',
      message: `git ${ver}`,
      evidence: [{ file: '.git' }],
    };
  },
};
