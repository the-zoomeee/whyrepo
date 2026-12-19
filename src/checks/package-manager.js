import { extractVersion, parseVersion } from '../semver.js';

/** @type {Record<string, { name: string, lockfiles: string[] }>} */
const PM_MAP = {
  pnpm: { name: 'pnpm', lockfiles: ['pnpm-lock.yaml'] },
  yarn: { name: 'yarn', lockfiles: ['yarn.lock'] },
  npm: { name: 'npm', lockfiles: ['package-lock.json', 'npm-shrinkwrap.json'] },
  bun: { name: 'bun', lockfiles: ['bun.lock', 'bun.lockb'] },
};

/**
 * Parse a `packageManager` string like "pnpm@9.12.0+sha256.abc".
 * @param {string} raw
 * @returns {{ name: string, version: string | null } | null}
 */
function parsePackageManagerField(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.split('+')[0].trim();
  const [name, version] = cleaned.split('@');
  if (!name || !PM_MAP[name]) return null;
  return { name, version: version || null };
}

/**
 * Build install/enable fix hint for a missing package manager.
 * @param {string} pm
 * @param {string | null} version
 * @param {import('../types.js').Platform} platform
 */
function buildPmFix(pm, version, platform) {
  if (pm === 'pnpm' || pm === 'yarn') {
    if (version) return `corepack enable && corepack prepare ${pm}@${version} --activate`;
    return `corepack enable  (or npm install -g ${pm})`;
  }
  if (pm === 'bun') {
    if (platform === 'win32') return `powershell -c "irm bun.sh/install.ps1 | iex"`;
    return `curl -fsSL https://bun.sh/install | bash`;
  }
  return version ? `npm install -g npm@${version}` : `Install Node.js (includes npm)`;
}

/** @type {import('../types.js').CheckPlugin} */
export const packageManagerCheck = {
  id: 'package-manager',
  title: 'Package manager',
  category: 'packages',
  description: 'Verifies the package manager declared in packageManager / lockfiles is installed and checks for conflicting lockfiles.',
  whatItChecks: [
    'Reads package.json#packageManager and package.json#devEngines.packageManager.',
    'Inspects lockfiles: pnpm-lock.yaml, yarn.lock, package-lock.json, npm-shrinkwrap.json, bun.lock, bun.lockb.',
    'Detects multiple conflicting lockfiles (e.g. both package-lock.json and pnpm-lock.yaml).',
    'Verifies the expected package manager is installed and checks major version alignment.',
  ],
  detect(repo) {
    return Boolean(repo.packageJson || repo.lockfiles.length > 0);
  },
  async run(ctx) {
    const { repo, runner } = ctx;
    /** @type {import('../types.js').CheckResult[]} */
    const out = [];

    const declaredRaw = typeof repo.packageJson?.packageManager === 'string'
      ? repo.packageJson.packageManager
      : null;
    const declared = declaredRaw ? parsePackageManagerField(declaredRaw) : null;

    // Also support newer devEngines.packageManager and engines.<pm> (e.g. engines.pnpm)
    const devPm = /** @type {any} */ (repo.packageJson?.devEngines)?.packageManager;
    const devDeclared = !declared && devPm && typeof devPm.name === 'string' && PM_MAP[devPm.name]
      ? { name: devPm.name, version: typeof devPm.version === 'string' ? devPm.version : null }
      : null;

    let engineDeclared = null;
    if (!declared && !devDeclared && repo.packageJson?.engines && typeof repo.packageJson.engines === 'object') {
      for (const pmName of Object.keys(PM_MAP)) {
        const engVer = /** @type {Record<string, unknown>} */ (repo.packageJson.engines)[pmName];
        if (typeof engVer === 'string' && engVer.trim()) {
          engineDeclared = { name: pmName, version: engVer.trim() };
          break;
        }
      }
    }

    const effectiveDeclared = declared || devDeclared || engineDeclared;

    // Determine lockfile managers
    /** @type {Array<{ pm: string, file: string }>} */
    const lockfileManagers = [];
    for (const lf of repo.lockfiles) {
      for (const [pm, info] of Object.entries(PM_MAP)) {
        if (info.lockfiles.includes(lf)) {
          lockfileManagers.push({ pm, file: lf });
        }
      }
    }

    const distinctLockPms = [...new Set(lockfileManagers.map((x) => x.pm))];

    // Warn on conflicting lockfiles from different package managers
    if (distinctLockPms.length > 1) {
      out.push({
        id: 'package-manager:lockfiles',
        title: 'Conflicting lockfiles',
        category: 'packages',
        status: 'warn',
        message: `Multiple lockfiles found: ${repo.lockfiles.join(', ')}`,
        evidence: repo.lockfiles.map((f) => ({ file: f, detail: 'lockfile present' })),
        fix: effectiveDeclared
          ? `Keep only ${PM_MAP[effectiveDeclared.name].lockfiles[0]} to match packageManager (${effectiveDeclared.name})`
          : `Remove unused lockfiles so contributors install with one consistent package manager`,
        explain:
          'Having lockfiles from more than one package manager causes dependency drift between developers and CI.',
      });
    }

    const expectedPm = effectiveDeclared?.name || distinctLockPms[0] || 'npm';
    const expectedVersion = effectiveDeclared?.version || null;
    const reason = effectiveDeclared
      ? `package.json declares "${effectiveDeclared.name}${expectedVersion ? `@${expectedVersion}` : ''}"`
      : distinctLockPms.length > 0
        ? `repo uses ${lockfileManagers[0].file}`
        : 'default Node.js package manager';

    /** @type {import('../types.js').EvidenceItem[]} */
    const evidence = [];
    if (declaredRaw) {
      evidence.push({ file: 'package.json', line: repo.findLine('package.json', '"packageManager"'), detail: declaredRaw });
    } else if (devDeclared) {
      evidence.push({ file: 'package.json', line: repo.findLine('package.json', '"devEngines"'), detail: devDeclared.name });
    }
    for (const lf of repo.lockfiles) {
      evidence.push({ file: lf });
    }

    // Check presence & version using allow-listed command
    const onPath = runner.findOnPath(expectedPm);
    if (!onPath) {
      const verRes = await runner.run(expectedPm, ['--version']);
      if (!verRes.ok) {
        out.push({
          id: 'package-manager',
          title: 'Package manager',
          category: 'packages',
          status: 'fail',
          message: `${expectedPm} not found (${reason})`,
          evidence,
          fix: buildPmFix(expectedPm, expectedVersion, repo.platform),
          explain:
            `This repository expects ${expectedPm} (${reason}), but \`${expectedPm}\` could not be found on your PATH.`,
        });
        return out;
      }
    }

    const verRes = await runner.run(expectedPm, ['--version']);
    const installedVer = verRes.ok ? extractVersion(verRes.stdout || verRes.stderr) : null;

    if (!installedVer) {
      out.push({
        id: 'package-manager',
        title: 'Package manager',
        category: 'packages',
        status: 'warn',
        message: `${expectedPm} found on PATH but version could not be read (${reason})`,
        evidence,
        fix: buildPmFix(expectedPm, expectedVersion, repo.platform),
      });
      return out;
    }

    if (expectedVersion) {
      const reqVer = parseVersion(expectedVersion);
      if (reqVer && installedVer.major !== reqVer.major) {
        out.push({
          id: 'package-manager',
          title: 'Package manager',
          category: 'packages',
          status: 'warn',
          message: `${expectedPm} ${installedVer.raw} installed, repo pins ${expectedPm}@${expectedVersion}`,
          evidence,
          fix: expectedPm === 'npm'
            ? `npm install -g npm@${expectedVersion}`
            : `corepack enable && corepack prepare ${expectedPm}@${expectedVersion} --activate`,
          explain:
            `A major version mismatch in ${expectedPm} can produce incompatible lockfile diffs or fail install scripts.`,
        });
        return out;
      }
    }

    out.push({
      id: 'package-manager',
      title: 'Package manager',
      category: 'packages',
      status: 'pass',
      message: `${expectedPm} ${installedVer.raw} (${reason})`,
      evidence,
    });

    return out;
  },
};
