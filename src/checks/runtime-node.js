import { extractSuggestedVersion, NODE_LTS_CODENAMES, satisfiesRange } from '../semver.js';

/**
 * Detect installed/active Node version managers on the user's machine.
 * @param {import('../types.js').RunContext} ctx
 * @returns {{ active: string | null, installed: string[] }}
 */
function detectVersionManagers(ctx) {
  const { env } = ctx.repo;
  const { runner } = ctx;
  /** @type {string[]} */
  const installed = [];

  if (runner.findOnPath('volta') || env.VOLTA_HOME) installed.push('volta');
  if (runner.findOnPath('fnm') || env.FNM_DIR || env.FNM_MULTISHELL_PATH) installed.push('fnm');
  if (runner.findOnPath('mise') || env.MISE_SHELL || env.__MISE_DIFF) installed.push('mise');
  if (runner.findOnPath('asdf') || env.ASDF_DIR) installed.push('asdf');
  if (runner.findOnPath('nvm') || env.NVM_DIR || env.NVM_HOME) installed.push('nvm');

  let active = null;
  if (env.FNM_MULTISHELL_PATH) active = 'fnm';
  else if (env.MISE_SHELL || env.__MISE_DIFF) active = 'mise';
  else if (env.VOLTA_HOME) active = 'volta';
  else if (env.NVM_BIN || env.NVM_SYMLINK) active = 'nvm';
  else if (env.ASDF_DIR) active = 'asdf';

  return { active, installed };
}

/**
 * Build a tailored fix command based on detected version manager & platform.
 * @param {string} targetVersion
 * @param {string | null} activeManager
 * @param {string[]} installed
 * @param {import('../types.js').Platform} platform
 */
function buildNodeFixHint(targetVersion, activeManager, installed, platform) {
  const clean = targetVersion.replace(/^v/, '');
  const mgr = activeManager || installed[0] || null;
  if (mgr === 'nvm') {
    return platform === 'win32'
      ? `nvm install ${clean} && nvm use ${clean}`
      : `nvm install ${clean} && nvm use ${clean}`;
  }
  if (mgr === 'fnm') return `fnm install ${clean} && fnm use ${clean}`;
  if (mgr === 'volta') return `volta install node@${clean}`;
  if (mgr === 'mise') return `mise install node@${clean}`;
  if (mgr === 'asdf') return `asdf install nodejs ${clean} && asdf local nodejs ${clean}`;
  if (platform === 'darwin') return `brew install node@${extractSuggestedVersion(clean)?.split('.')[0] ?? clean}  (or install fnm/nvm)`;
  if (platform === 'win32') return `winget install OpenJS.NodeJS.LTS  (or use fnm / nvm-windows)`;
  return `Install Node ${clean} via fnm, nvm, or mise`;
}

/**
 * Parse `nodejs <version>` from `.tool-versions`.
 * @param {string} text
 * @returns {{ value: string, line: number } | null}
 */
function parseToolVersionsNode(text) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const clean = lines[i].replace(/#.*$/, '').trim();
    const m = /^nodejs\s+(\S+)/.exec(clean);
    if (m) return { value: m[1], line: i + 1 };
  }
  return null;
}

/**
 * Parse `node = "<version>"` from `.mise.toml` or `mise.toml`.
 * @param {string} text
 * @returns {{ value: string, line: number } | null}
 */
function parseMiseNode(text) {
  const lines = text.split(/\r?\n/);
  let inTools = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].replace(/#.*$/, '').trim();
    if (!trimmed) continue;
    if (/^\[(.+)\]$/.test(trimmed)) {
      inTools = /^\[tools\]$/i.test(trimmed);
      continue;
    }
    if (inTools) {
      const m = /^node\s*=\s*['"]([^'"]+)['"]/.exec(trimmed);
      if (m) return { value: m[1], line: i + 1 };
    }
  }
  return null;
}

/**
 * @typedef {{ source: string, spec: string, line?: number }} NodeRequirement
 */

/**
 * Collect all Node.js version requirements declared in the repo root.
 * @param {import('../types.js').RepoContext} repo
 * @returns {NodeRequirement[]}
 */
export function collectNodeRequirements(repo) {
  /** @type {NodeRequirement[]} */
  const reqs = [];

  for (const file of ['.nvmrc', '.node-version']) {
    const text = repo.readText(file);
    if (text) {
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const clean = lines[i].replace(/#.*$/, '').trim();
        if (clean) {
          reqs.push({ source: file, spec: clean, line: i + 1 });
          break;
        }
      }
    }
  }

  const toolVersions = repo.readText('.tool-versions');
  if (toolVersions) {
    const parsed = parseToolVersionsNode(toolVersions);
    if (parsed) reqs.push({ source: '.tool-versions', spec: parsed.value, line: parsed.line });
  }

  for (const miseFile of ['.mise.toml', 'mise.toml']) {
    const miseText = repo.readText(miseFile);
    if (miseText) {
      const parsed = parseMiseNode(miseText);
      if (parsed) reqs.push({ source: miseFile, spec: parsed.value, line: parsed.line });
    }
  }

  const enginesNode = /** @type {any} */ (repo.packageJson?.engines)?.node;
  if (typeof enginesNode === 'string' && enginesNode.trim()) {
    reqs.push({
      source: 'package.json#engines.node',
      spec: enginesNode.trim(),
      line: repo.findLine('package.json', '"node"'),
    });
  }

  const voltaNode = /** @type {any} */ (repo.packageJson?.volta)?.node;
  if (typeof voltaNode === 'string' && voltaNode.trim()) {
    reqs.push({
      source: 'package.json#volta.node',
      spec: voltaNode.trim(),
      line: repo.findLine('package.json', '"volta"'),
    });
  }

  return reqs;
}

/** @type {import('../types.js').CheckPlugin} */
export const runtimeNodeCheck = {
  id: 'runtime-node',
  title: 'Node.js runtime',
  category: 'runtime',
  description: 'Checks installed Node.js version against .nvmrc, .node-version, .tool-versions, mise, volta, and package.json engines.',
  whatItChecks: [
    'Reads .nvmrc, .node-version, .tool-versions (nodejs entry), .mise.toml/mise.toml, package.json#engines.node, and package.json#volta.node.',
    'Compares your current Node version against every declared requirement using semver matching.',
    'Detects active version managers (nvm, fnm, volta, asdf, mise) to give accurate switch/install hints and warn when multiple managers are present.',
  ],
  detect(repo) {
    return Boolean(
      repo.packageJson ||
      repo.exists('.nvmrc') ||
      repo.exists('.node-version') ||
      repo.exists('.tool-versions') ||
      repo.exists('.mise.toml') ||
      repo.exists('mise.toml')
    );
  },
  async run(ctx) {
    const current = ctx.nodeVersion.replace(/^v/, '');
    const reqs = collectNodeRequirements(ctx.repo);
    const managers = detectVersionManagers(ctx);

    if (reqs.length === 0) {
      return {
        status: 'pass',
        message: `Node ${current}`,
        evidence: ctx.repo.packageJson ? [{ file: 'package.json', detail: 'no engines.node specified' }] : [],
        details: { current, managers },
      };
    }

    /** @type {NodeRequirement[]} */
    const failures = [];
    /** @type {NodeRequirement[]} */
    const uncertain = [];
    /** @type {import('../types.js').EvidenceItem[]} */
    const evidence = [];

    for (const req of reqs) {
      const filePart = req.source.split('#')[0];
      evidence.push({ file: filePart, line: req.line, detail: req.source.includes('#') ? `${req.source}: ${req.spec}` : req.spec });

      // Special handling for lts/<codename>
      const ltsMatch = /^lts\/([a-z]+)$/i.exec(req.spec);
      if (ltsMatch) {
        const expectedMajor = NODE_LTS_CODENAMES[ltsMatch[1].toLowerCase()];
        if (expectedMajor) {
          const ok = satisfiesRange(current, String(expectedMajor));
          if (ok === false) failures.push({ ...req, spec: `${expectedMajor} (${req.spec})` });
          continue;
        }
      }

      const ok = satisfiesRange(current, req.spec);
      if (ok === false) failures.push(req);
      else if (ok === null) uncertain.push(req);
    }

    // Warn if multiple version managers might shadow each other
    const multiMgrNote = managers.installed.length > 1
      ? ` Multiple version managers detected (${managers.installed.join(', ')}) — ensure the right one is active.`
      : '';

    if (failures.length > 0) {
      const first = failures[0];
      const suggested = extractSuggestedVersion(first.spec) || first.spec;
      return {
        status: 'fail',
        message: `Node ${current} does not match ${first.source} (${first.spec})${failures.length > 1 ? ` [+${failures.length - 1} more]` : ''}`,
        evidence,
        fix: buildNodeFixHint(suggested, managers.active, managers.installed, ctx.repo.platform),
        explain:
          `Your machine is running Node ${current}, which does not satisfy ${failures.map((f) => `${f.source}="${f.spec}"`).join(', ')}.${multiMgrNote}`,
        details: { current, requirements: reqs, failures, managers },
      };
    }

    if (uncertain.length > 0) {
      const first = uncertain[0];
      return {
        status: 'warn',
        message: `Node ${current} installed (cannot strictly verify alias "${first.spec}" in ${first.source})`,
        evidence,
        explain:
          `The repo pins a symbolic Node alias (${first.spec}) instead of a numeric version.${multiMgrNote}`,
        details: { current, requirements: reqs, uncertain, managers },
      };
    }

    const sourcesSummary = reqs.length === 1 ? `matches ${reqs[0].source}` : `matches ${reqs.map((r) => r.source.split('#')[0]).join(', ')}`;
    return {
      status: 'pass',
      message: `Node ${current} (${sourcesSummary})`,
      evidence,
      details: { current, requirements: reqs, managers },
    };
  },
};
