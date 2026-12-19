import path from 'node:path';

/**
 * Extract build output entry paths (like "dist/index.js") from a workspace package.json.
 * @param {Record<string, unknown> | null} pkg
 * @returns {string[]}
 */
function extractBuiltEntries(pkg) {
  if (!pkg) return [];
  /** @type {string[]} */
  const candidates = [];

  for (const field of ['main', 'module', 'types', 'typings']) {
    const val = pkg[field];
    if (typeof val === 'string' && /^(?:\.\/)?(?:dist|build|lib|out)\//.test(val)) {
      candidates.push(val.replace(/^\.\//, ''));
    }
  }

  const collectFromExports = (/** @type {unknown} */ node) => {
    if (!node) return;
    if (typeof node === 'string') {
      if (/^(?:\.\/)?(?:dist|build|lib|out)\//.test(node)) {
        candidates.push(node.replace(/^\.\//, ''));
      }
      return;
    }
    if (typeof node === 'object') {
      for (const v of Object.values(/** @type {Record<string, unknown>} */ (node))) {
        collectFromExports(v);
      }
    }
  };
  collectFromExports(pkg.exports);

  return [...new Set(candidates)];
}

/** @type {import('../types.js').CheckPlugin} */
export const buildReadinessCheck = {
  id: 'build-readiness',
  title: 'Codegen & build readiness',
  category: 'packages',
  description: 'Checks for generated Prisma client and missing monorepo workspace build outputs (dist/).',
  whatItChecks: [
    'When prisma/schema.prisma or @prisma/client exists alongside node_modules, checks that Prisma client has been generated.',
    'In monorepos, checks if workspace packages whose main/exports point to dist/ or build/ have not been built yet.',
  ],
  detect(repo) {
    const hasPrisma = repo.exists('prisma/schema.prisma') || Boolean(
      /** @type {any} */ (repo.packageJson?.dependencies)?.['@prisma/client'] ||
      /** @type {any} */ (repo.packageJson?.devDependencies)?.prisma
    );
    return hasPrisma || repo.workspaces.length > 0;
  },
  async run(ctx) {
    const { repo } = ctx;
    /** @type {import('../types.js').CheckResult[]} */
    const results = [];

    // 1. Prisma client generation check
    const hasPrisma = repo.exists('prisma/schema.prisma') || Boolean(
      /** @type {any} */ (repo.packageJson?.dependencies)?.['@prisma/client']
    );
    if (hasPrisma && repo.exists('node_modules')) {
      const schemaText = repo.readText('prisma/schema.prisma') || '';
      const customOutMatch = /output\s*=\s*['"]([^'"]+)['"]/.exec(schemaText);
      const prismaExists = customOutMatch
        ? repo.exists(path.join('prisma', customOutMatch[1]).replace(/\\/g, '/')) || repo.exists(customOutMatch[1])
        : repo.exists('node_modules/.prisma/client/index.js') || repo.exists('node_modules/.prisma/client/default.js');

      if (!prismaExists) {
        results.push({
          id: 'build-readiness:prisma',
          title: 'Prisma client',
          category: 'packages',
          status: 'warn',
          message: 'Prisma schema detected, but generated Prisma client was not found',
          evidence: [{ file: repo.exists('prisma/schema.prisma') ? 'prisma/schema.prisma' : 'package.json' }],
          fix: 'npx prisma generate',
          explain: 'Importing @prisma/client fails until `prisma generate` builds the client types and runtime.',
        });
      } else {
        results.push({
          id: 'build-readiness:prisma',
          title: 'Prisma client',
          category: 'packages',
          status: 'pass',
          message: 'Prisma client generated',
          evidence: [{ file: repo.exists('prisma/schema.prisma') ? 'prisma/schema.prisma' : 'node_modules/.prisma/client' }],
        });
      }
    }

    // 2. Monorepo workspace dist/ build artifacts
    if (repo.workspaces.length > 0) {
      /** @type {Array<{ name: string, relPath: string, entry: string }>} */
      const unbuilt = [];
      let checked = 0;

      for (const ws of repo.workspaces) {
        const entries = extractBuiltEntries(ws.packageJson);
        if (entries.length === 0) continue;
        // Only flag if the workspace actually defines a build script (not pure TS source export)
        const hasBuildScript = Boolean(/** @type {any} */ (ws.packageJson?.scripts)?.build || /** @type {any} */ (repo.packageJson?.scripts)?.build);
        if (!hasBuildScript) continue;
        checked++;
        const firstEntry = entries[0];
        if (!repo.exists(path.posix.join(ws.relPath, firstEntry))) {
          unbuilt.push({ name: ws.name, relPath: ws.relPath, entry: firstEntry });
        }
      }

      if (unbuilt.length > 0) {
        const rootBuild = /** @type {any} */ (repo.packageJson?.scripts)?.build ? 'npm run build' : 'build workspace packages';
        const pm = repo.exists('pnpm-lock.yaml') ? 'pnpm build' : repo.exists('yarn.lock') ? 'yarn build' : rootBuild;
        results.push({
          id: 'build-readiness:workspaces',
          title: 'Workspace builds',
          category: 'packages',
          status: 'warn',
          message: `${unbuilt.length} workspace package(s) missing built output: ${unbuilt.slice(0, 3).map((u) => u.name).join(', ')}`,
          evidence: unbuilt.slice(0, 5).map((u) => ({ file: `${u.relPath}/package.json`, detail: `missing ${u.entry}` })),
          fix: pm,
          explain:
            'Internal monorepo packages point `main`/`exports` to compiled dist/ files that do not exist yet.',
        });
      } else if (checked > 0) {
        results.push({
          id: 'build-readiness:workspaces',
          title: 'Workspace builds',
          category: 'packages',
          status: 'pass',
          message: `All ${checked} compiled workspace package(s) have built outputs`,
          evidence: [],
        });
      }
    }

    if (results.length === 0) {
      return { status: 'skip', message: 'No pending codegen or workspace build outputs detected', evidence: [] };
    }
    return results;
  },
};
