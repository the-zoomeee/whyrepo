import { parseEnvKeys } from './env-vars.js';
import { collectNodeRequirements } from './runtime-node.js';

/**
 * Check if package.json declares any dependencies.
 * @param {Record<string, unknown> | null} pkg
 */
function hasDeps(pkg) {
  if (!pkg) return false;
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const val = pkg[field];
    if (val && typeof val === 'object' && Object.keys(val).length > 0) return true;
  }
  return false;
}

/** @type {import('../types.js').CheckPlugin} */
export const maintainerHygieneCheck = {
  id: 'maintainer-hygiene',
  title: 'Maintainer onboarding hints',
  category: 'environment',
  description: 'Gently flags missing onboarding files that help new contributors (.nvmrc/engines.node, .env.example, lockfile).',
  whatItChecks: [
    'Notes when package.json exists without a pinned Node version (.nvmrc, .node-version, .tool-versions, mise, volta, or engines.node).',
    'Notes when a local .env / .env.local exists without a committed .env.example template (key count only — values are never read or printed).',
    'Notes when package.json declares dependencies without a lockfile.',
  ],
  detect(repo) {
    return Boolean(repo.packageJson || repo.envFiles.length > 0);
  },
  async run(ctx) {
    const { repo } = ctx;
    /** @type {import('../types.js').CheckResult[]} */
    const hints = [];

    if (repo.packageJson) {
      const nodeReqs = collectNodeRequirements(repo);
      if (nodeReqs.length === 0) {
        hints.push({
          id: 'maintainer-hygiene:node-pin',
          title: 'Pin Node version',
          category: 'environment',
          status: 'warn',
          message: 'No Node.js version pinned in repo (helps prevent onboarding mismatches)',
          evidence: [{ file: 'package.json', detail: 'no engines.node, .nvmrc, or .node-version' }],
          fix: 'Add "engines": { "node": ">=<oldest version you support>" } to package.json (e.g. ">=20"), or run `node -v > .nvmrc` to pin the version you develop on',
          explain:
            'Pinning a Node version lets contributors and CI catch incompatible runtimes immediately.',
        });
      }

      if (hasDeps(repo.packageJson) && repo.lockfiles.length === 0) {
        hints.push({
          id: 'maintainer-hygiene:lockfile',
          title: 'Missing lockfile',
          category: 'environment',
          status: 'warn',
          message: 'Dependencies declared in package.json, but no lockfile found',
          evidence: [{ file: 'package.json', detail: 'no package-lock.json / pnpm-lock.yaml / yarn.lock / bun.lock' }],
          fix: 'Run your package manager install and commit the generated lockfile',
          explain:
            'Committing a lockfile ensures reproducible installs across contributors and CI.',
        });
      }
    }

    if (repo.envFiles.length > 0 && repo.envTemplates.length === 0) {
      const envFile = repo.envFiles[0];
      const text = repo.readText(envFile) || '';
      const keyCount = parseEnvKeys(text).length;
      if (keyCount > 0) {
        hints.push({
          id: 'maintainer-hygiene:env-example',
          title: 'Missing .env.example',
          category: 'environment',
          status: 'warn',
          message: `Found ${envFile} (${keyCount} key${keyCount === 1 ? '' : 's'}) with no .env.example template for contributors`,
          evidence: [{ file: envFile, detail: `${keyCount} key(s) present (values redacted)` }],
          fix: 'Create a .env.example listing the required key names with empty/placeholder values',
          explain:
            'A committed .env.example documents which environment variables the app expects without exposing real secrets.',
        });
      }
    }

    if (hints.length === 0) {
      return {
        status: 'skip',
        message: 'Onboarding manifests present (.nvmrc/engines, lockfile, .env.example)',
        evidence: [],
      };
    }

    return hints;
  },
};
