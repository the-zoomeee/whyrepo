/**
 * Determine the preferred install command based on packageManager / lockfiles.
 * @param {import('../types.js').RepoContext} repo
 */
function inferInstallCommand(repo) {
  const pmField = typeof repo.packageJson?.packageManager === 'string'
    ? repo.packageJson.packageManager.split('@')[0]
    : '';
  if (pmField === 'pnpm' || repo.exists('pnpm-lock.yaml')) return 'pnpm install';
  if (pmField === 'yarn' || repo.exists('yarn.lock')) return 'yarn install';
  if (pmField === 'bun' || repo.exists('bun.lock') || repo.exists('bun.lockb')) return 'bun install';
  return 'npm install';
}

/**
 * Check if package.json declares any dependencies at all.
 * @param {Record<string, unknown> | null} pkg
 */
function hasDeclaredDeps(pkg) {
  if (!pkg) return false;
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const val = pkg[field];
    if (val && typeof val === 'object' && Object.keys(val).length > 0) return true;
  }
  return false;
}

/**
 * Compare actual package versions between `package-lock.json` and `node_modules/.package-lock.json`
 * (lockfileVersion 2/3). Eliminates false-positive staleness warnings caused by `git pull`/`git checkout`
 * bumping mtime without changing any installed package versions.
 *
 * Returns `null` if comparison isn't possible (e.g. lockfile v1 or missing/malformed JSON).
 * @param {import('../types.js').RepoContext} repo
 * @returns {{ inSync: boolean, diffPackages: string[], missingPackages: string[] } | null}
 */
function compareNpmLockfiles(repo) {
  const rootLock = /** @type {any} */ (repo.readJson('package-lock.json'));
  const installedLock = /** @type {any} */ (repo.readJson('node_modules/.package-lock.json'));
  if (!rootLock || !installedLock) return null;
  if (!rootLock.packages || typeof rootLock.packages !== 'object') return null;
  if (!installedLock.packages || typeof installedLock.packages !== 'object') return null;

  /** @type {string[]} */
  const diffPackages = [];
  /** @type {string[]} */
  const missingPackages = [];

  for (const [pkgPath, meta] of Object.entries(rootLock.packages)) {
    if (!pkgPath || !pkgPath.startsWith('node_modules/')) continue;
    if (!meta || typeof meta !== 'object') continue;
    // Skip optional packages that might legitimately be skipped for the current OS/arch
    if (/** @type {any} */ (meta).optional) continue;

    const expectedVersion = /** @type {any} */ (meta).version;
    if (!expectedVersion) continue;

    const installedMeta = installedLock.packages[pkgPath];
    const displayName = pkgPath.slice('node_modules/'.length).replace(/.*node_modules\//, '');

    if (!installedMeta) {
      missingPackages.push(displayName);
    } else if (installedMeta.version && installedMeta.version !== expectedVersion) {
      diffPackages.push(`${displayName} (${installedMeta.version} → ${expectedVersion})`);
    }
  }

  return {
    inSync: diffPackages.length === 0 && missingPackages.length === 0,
    diffPackages: [...new Set(diffPackages)],
    missingPackages: [...new Set(missingPackages)],
  };
}

/**
 * Find direct dependencies declared in package.json whose folders are missing from node_modules.
 * @param {import('../types.js').RepoContext} repo
 * @returns {string[]}
 */
function findMissingDirectDeps(repo) {
  const pkg = repo.packageJson;
  if (!pkg) return [];
  /** @type {string[]} */
  const missing = [];
  for (const field of ['dependencies', 'devDependencies']) {
    const map = pkg[field];
    if (!map || typeof map !== 'object') continue;
    for (const name of Object.keys(map)) {
      if (!repo.exists(`node_modules/${name}`)) {
        missing.push(name);
      }
    }
  }
  return [...new Set(missing)];
}

/** @type {import('../types.js').CheckPlugin} */
export const dependenciesCheck = {
  id: 'dependencies',
  title: 'Dependencies installed',
  category: 'packages',
  description: 'Checks that node_modules exists and matches the lockfile (comparing actual package versions for npm, not just timestamps).',
  whatItChecks: [
    'Verifies node_modules directory exists when dependencies are declared.',
    'For npm lockfile v2/v3, compares actual package versions in package-lock.json vs node_modules/.package-lock.json to avoid false positives after git checkout.',
    'For pnpm/yarn/bun, checks direct dependencies exist in node_modules and compares lockfile/package.json timestamps as a fallback.',
    'Checks whether Yarn PnP (.pnp.cjs) is in use so PnP repos do not get false-positive failures.',
  ],
  detect(repo) {
    return Boolean(repo.packageJson && (hasDeclaredDeps(repo.packageJson) || repo.workspaces.some((w) => hasDeclaredDeps(w.packageJson))));
  },
  async run(ctx) {
    const { repo } = ctx;
    const installCmd = inferInstallCommand(repo);

    // Yarn PnP support
    if (repo.exists('.pnp.cjs') || repo.exists('.pnp.js')) {
      return {
        status: 'pass',
        message: 'Yarn PnP dependencies present (.pnp.cjs)',
        evidence: [{ file: repo.exists('.pnp.cjs') ? '.pnp.cjs' : '.pnp.js' }],
      };
    }

    if (!repo.exists('node_modules')) {
      return {
        status: 'fail',
        message: 'Dependencies not installed (node_modules missing)',
        evidence: [{ file: 'package.json', detail: 'dependencies declared, node_modules absent' }],
        fix: installCmd,
        explain: 'package.json declares dependencies, but no node_modules directory (or Yarn PnP manifest) was found.',
      };
    }

    // Content-based npm lockfile check (eliminates timestamp-only false positives)
    if (repo.exists('package-lock.json') && repo.exists('node_modules/.package-lock.json')) {
      const comparison = compareNpmLockfiles(repo);
      if (comparison) {
        if (!comparison.inSync) {
          const items = [
            ...comparison.missingPackages.map((p) => `${p} (missing)`),
            ...comparison.diffPackages,
          ];
          const preview = items.length <= 4 ? items.join(', ') : `${items.slice(0, 4).join(', ')} (+${items.length - 4} more)`;
          return {
            status: 'warn',
            message: `node_modules is out of sync with package-lock.json (${items.length} package${items.length === 1 ? '' : 's'} differ: ${preview})`,
            evidence: [
              { file: 'package-lock.json', detail: `${comparison.missingPackages.length} missing, ${comparison.diffPackages.length} version mismatch` },
              { file: 'node_modules/.package-lock.json' },
            ],
            fix: installCmd,
            explain:
              `Comparing package-lock.json against node_modules/.package-lock.json found actual package differences. Running \`${installCmd}\` will sync them.`,
            details: {
              missingPackages: comparison.missingPackages.slice(0, 20),
              diffPackages: comparison.diffPackages.slice(0, 20),
            },
          };
        }

        // Also check direct package.json deps not yet reflected in lockfile
        const missingDirect = findMissingDirectDeps(repo);
        if (missingDirect.length > 0) {
          const preview = missingDirect.length <= 4 ? missingDirect.join(', ') : `${missingDirect.slice(0, 4).join(', ')} (+${missingDirect.length - 4} more)`;
          return {
            status: 'warn',
            message: `node_modules is missing declared dependencies from package.json: ${preview}`,
            evidence: [{ file: 'package.json', detail: `${missingDirect.length} missing in node_modules` }],
            fix: installCmd,
            explain: 'One or more dependencies in package.json do not exist inside node_modules yet.',
          };
        }

        return {
          status: 'pass',
          message: 'node_modules verified in sync with package-lock.json',
          evidence: [{ file: 'node_modules/.package-lock.json', detail: 'package versions match' }],
        };
      }
    }

    // Fallback for pnpm / yarn / bun / lockfile v1: check direct deps + timestamps
    if (!repo.workspaces.length) {
      const missingDirect = findMissingDirectDeps(repo);
      if (missingDirect.length > 0) {
        const preview = missingDirect.length <= 4 ? missingDirect.join(', ') : `${missingDirect.slice(0, 4).join(', ')} (+${missingDirect.length - 4} more)`;
        return {
          status: 'warn',
          message: `node_modules is missing declared dependencies: ${preview}`,
          evidence: [{ file: 'package.json', detail: `${missingDirect.length} missing in node_modules` }],
          fix: installCmd,
        };
      }
    }

    // Compare lockfile timestamp with PM install marker (or node_modules dir)
    const markers = [
      'node_modules/.package-lock.json',
      'node_modules/.modules.yaml',
      'node_modules/.yarn-state.yml',
      'node_modules/.yarn-integrity',
      'node_modules',
    ];
    let markerPath = 'node_modules';
    let markerMtime = repo.statMtime('node_modules');
    for (const m of markers) {
      const mt = repo.statMtime(m);
      if (mt !== null) {
        markerPath = m;
        markerMtime = mt;
        break;
      }
    }

    const lockfile = repo.lockfiles[0];
    const lockMtime = lockfile ? repo.statMtime(lockfile) : null;
    const pkgMtime = repo.statMtime('package.json');

    // Allow a small 2s slack for git checkout / filesystem granularity
    const SLACK_MS = 2000;

    if (lockfile && lockMtime !== null && markerMtime !== null && lockMtime > markerMtime + SLACK_MS) {
      return {
        status: 'warn',
        message: `node_modules may be out of date (${lockfile} is newer than ${markerPath})`,
        evidence: [
          { file: lockfile, detail: 'modified more recently than installed dependencies' },
          { file: markerPath },
        ],
        fix: installCmd,
        explain:
          `The lockfile (${lockfile}) was updated more recently than your local installed dependencies. Running ${installCmd} will sync them.`,
      };
    }

    if (pkgMtime !== null && markerMtime !== null && pkgMtime > markerMtime + SLACK_MS) {
      return {
        status: 'warn',
        message: `node_modules may be out of date (package.json is newer than ${markerPath})`,
        evidence: [
          { file: 'package.json', detail: 'modified more recently than installed dependencies' },
          { file: markerPath },
        ],
        fix: installCmd,
        explain: 'package.json has changed since dependencies were last installed.',
      };
    }

    return {
      status: 'pass',
      message: lockfile ? `node_modules present (in sync with ${lockfile})` : 'node_modules present',
      evidence: [{ file: markerPath }],
    };
  },
};
