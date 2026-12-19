import { satisfiesRange } from '../semver.js';
import { collectNodeRequirements } from './runtime-node.js';

/**
 * Strip `//` and `/* *\/` comments and trailing commas from JSONC safely without corrupting strings.
 * @param {string} input
 * @returns {string}
 */
export function stripJsonComments(input) {
  let out = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
    } else if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
    } else {
      out += ch;
    }
  }

  // Strip trailing commas before } or ]
  return out.replace(/,\s*([}\]])/g, '$1');
}

/**
 * Parse `node-version` and `services` declarations from a GitHub Actions workflow YAML file.
 * @param {string} yaml
 * @returns {{ nodeVersions: string[], services: string[] }}
 */
export function parseWorkflowSpec(yaml) {
  /** @type {string[]} */
  const nodeVersions = [];
  /** @type {string[]} */
  const services = [];

  const lines = yaml.split(/\r?\n/);
  let inServices = false;
  let servicesIndent = -1;
  let svcNameIndent = -1;
  let inNodeMatrixList = false;
  let nodeMatrixIndent = -1;

  for (const rawLine of lines) {
    const cleaned = rawLine.replace(/#.*$/, '');
    if (!cleaned.trim()) continue;
    const indent = cleaned.search(/\S/);
    const trimmed = cleaned.trim();

    // Detect node-version: 20 | '20.x' | [18, 20, 22] | ${{ matrix.node-version }}
    const nvMatch = /^node-version\s*:\s*(.+)$/.exec(trimmed);
    if (nvMatch) {
      const val = nvMatch[1].trim();
      inNodeMatrixList = false;
      if (!val.includes('${{')) {
        if (val.startsWith('[') && val.endsWith(']')) {
          for (const item of val.slice(1, -1).split(',')) {
            const cleanItem = item.trim().replace(/^['"]|['"]$/g, '');
            if (/^\d/.test(cleanItem)) nodeVersions.push(cleanItem);
          }
        } else {
          const cleanItem = val.replace(/^['"]|['"]$/g, '');
          if (/^\d/.test(cleanItem)) nodeVersions.push(cleanItem);
        }
      }
    }

    // Matrix list form:
    // node-version:
    //   - 20
    //   - 22
    if (/^node-version\s*:\s*$/.test(trimmed)) {
      inNodeMatrixList = true;
      nodeMatrixIndent = indent;
      continue;
    }
    if (inNodeMatrixList) {
      if (indent > nodeMatrixIndent && trimmed.startsWith('-')) {
        const cleanItem = trimmed.slice(1).trim().replace(/^['"]|['"]$/g, '');
        if (/^\d/.test(cleanItem)) nodeVersions.push(cleanItem);
        continue;
      }
      if (indent <= nodeMatrixIndent) inNodeMatrixList = false;
    }

    // Detect workflow job `services:` blocks
    if (/^services\s*:\s*$/.test(trimmed)) {
      inServices = true;
      servicesIndent = indent;
      svcNameIndent = -1;
      continue;
    }
    if (inServices) {
      if (indent <= servicesIndent) {
        inServices = false;
        continue;
      }
      if (svcNameIndent === -1) svcNameIndent = indent;
      if (indent === svcNameIndent && /^([A-Za-z0-9_.-]+)\s*:\s*$/.test(trimmed)) {
        services.push(trimmed.replace(/:\s*$/, ''));
      }
    }
  }

  return {
    nodeVersions: [...new Set(nodeVersions)],
    services: [...new Set(services)],
  };
}

/**
 * Parse devcontainer.json / .devcontainer/devcontainer.json for Node image/feature & forwardPorts.
 * @param {string} raw
 * @returns {{ nodeVersion?: string, forwardPorts: number[], image?: string } | null}
 */
export function parseDevcontainer(raw) {
  try {
    const parsed = JSON.parse(stripJsonComments(raw));
    if (!parsed || typeof parsed !== 'object') return null;

    let nodeVersion;
    const image = typeof parsed.image === 'string' ? parsed.image : undefined;
    if (image) {
      const m = /(?:javascript-node|typescript-node|node)[:/-](\d+(?:\.\d+)?)/.exec(image);
      if (m) nodeVersion = m[1];
    }

    if (parsed.features && typeof parsed.features === 'object') {
      for (const [feat, opts] of Object.entries(parsed.features)) {
        if (/\/node\b|ghcr\.io\/devcontainers\/features\/node/i.test(feat)) {
          const v = opts && typeof opts === 'object' ? /** @type {any} */ (opts).version : undefined;
          if (typeof v === 'string' || typeof v === 'number') {
            nodeVersion = String(v);
          }
        }
      }
    }

    const forwardPorts = Array.isArray(parsed.forwardPorts)
      ? parsed.forwardPorts.map(Number).filter((/** @type {number} */ n) => Number.isInteger(n) && n > 0 && n <= 65535)
      : [];

    return { nodeVersion, forwardPorts, image };
  } catch {
    return null;
  }
}

/** @type {import('../types.js').CheckPlugin} */
export const ciDriftCheck = {
  id: 'ci-drift',
  title: 'CI & devcontainer alignment',
  category: 'runtime',
  description: 'Compares .github/workflows/*.yml and .devcontainer/devcontainer.json Node versions and services against repo pins and your local Node.',
  whatItChecks: [
    'Reads .devcontainer/devcontainer.json and devcontainer.json (supports JSONC comments).',
    'Reads .github/workflows/*.yml / *.yaml for setup-node `node-version` and job `services`.',
    'Warns when your local Node or .nvmrc / engines.node drifts from CI / devcontainer versions.',
  ],
  detect(repo) {
    const hasDevcontainer = repo.exists('.devcontainer/devcontainer.json') || repo.exists('devcontainer.json');
    const workflows = repo.listDir('.github/workflows').filter((f) => /\.ya?ml$/i.test(f));
    return hasDevcontainer || workflows.length > 0;
  },
  async run(ctx) {
    const { repo, nodeVersion } = ctx;
    const current = nodeVersion.replace(/^v/, '');
    const repoPins = collectNodeRequirements(repo);

    /** @type {Array<{ source: string, versions: string[], services: string[] }>} */
    const specs = [];

    for (const dcFile of ['.devcontainer/devcontainer.json', 'devcontainer.json']) {
      const text = repo.readText(dcFile);
      if (!text) continue;
      const dc = parseDevcontainer(text);
      if (dc && dc.nodeVersion && /^\d/.test(dc.nodeVersion)) {
        specs.push({ source: dcFile, versions: [dc.nodeVersion], services: [] });
      }
    }

    const wfFiles = repo.listDir('.github/workflows').filter((f) => /\.ya?ml$/i.test(f));
    for (const wf of wfFiles) {
      // Skip legacy/canary/nightly compatibility matrices so modern Node users aren't warned on legacy jobs
      if (/(?:^|[-_.])(legacy|nightly|canary|eol|backport)(?:[-_.]|$)/i.test(wf)) continue;
      const rel = `.github/workflows/${wf}`;
      const text = repo.readText(rel);
      if (!text) continue;
      const parsed = parseWorkflowSpec(text);
      if (parsed.nodeVersions.length > 0 || parsed.services.length > 0) {
        specs.push({ source: rel, versions: parsed.nodeVersions, services: parsed.services });
      }
    }

    if (specs.length === 0) {
      return { status: 'skip', message: 'No Node versions or services declared in CI workflows or devcontainer', evidence: [] };
    }

    /** @type {import('../types.js').CheckResult[]} */
    const results = [];

    // 1. Check CI/devcontainer Node versions against local Node and repo pins (.nvmrc/engines)
    const devcontainerSpecs = specs.filter((s) => s.source.endsWith('devcontainer.json') && s.versions.length > 0);
    const workflowSpecs = specs.filter((s) => !s.source.endsWith('devcontainer.json') && s.versions.length > 0);

    for (const s of devcontainerSpecs) {
      if (!s.versions.some((v) => satisfiesRange(current, v) === true)) {
        results.push({
          id: `ci-drift:${s.source}`,
          title: 'Devcontainer Node drift',
          category: 'runtime',
          status: 'warn',
          message: `Node ${current} differs from ${s.source} (${s.versions.join(', ')})`,
          evidence: [{ file: s.source, detail: `node-version: ${s.versions.join(', ')}` }],
          fix: `Align your local Node or ${s.source} (${s.versions.join(', ')})`,
        });
      }
    }

    if (workflowSpecs.length > 0 && !workflowSpecs.some((s) => s.versions.some((v) => satisfiesRange(current, v) === true))) {
      const primary = workflowSpecs[0];
      results.push({
        id: `ci-drift:${primary.source}`,
        title: 'CI Node drift',
        category: 'runtime',
        status: 'warn',
        message: `Node ${current} differs from ${primary.source} (${primary.versions.join(', ')})`,
        evidence: workflowSpecs.map((s) => ({ file: s.source, detail: `node-version: ${s.versions.join(', ')}` })),
        fix: `Align your local Node or ${primary.source} (tested versions: ${primary.versions.join(', ')})`,
        explain:
          `${primary.source} specifies Node ${primary.versions.join(', ')}, whereas your machine is running Node ${current}.`,
      });
    }

    const versionSpecs = [...devcontainerSpecs, ...workflowSpecs];

    for (const s of versionSpecs) {
      // Check drift between .nvmrc / .node-version and CI
      const exactPin = repoPins.find((p) => p.source === '.nvmrc' || p.source === '.node-version');
      if (exactPin) {
        const pinMatchesCi = s.versions.some((v) => satisfiesRange(exactPin.spec, v) === true || satisfiesRange(v, exactPin.spec) === true);
        if (!pinMatchesCi) {
          results.push({
            id: `ci-drift:pin-mismatch`,
            title: 'Repo vs CI Node pin drift',
            category: 'runtime',
            status: 'warn',
            message: `${exactPin.source} (${exactPin.spec}) does not match ${s.source} (${s.versions.join(', ')})`,
            evidence: [
              { file: exactPin.source, line: exactPin.line, detail: exactPin.spec },
              { file: s.source, detail: s.versions.join(', ') },
            ],
            fix: `Update ${exactPin.source} or ${s.source} so local dev and CI run the same Node version`,
          });
          break;
        }
      }
    }

    // 2. Check CI services vs local docker-compose
    const ciServices = [...new Set(specs.flatMap((s) => s.services))];
    if (ciServices.length > 0 && repo.composeFiles.length === 0) {
      results.push({
        id: 'ci-drift:services',
        title: 'CI services',
        category: 'services',
        status: 'warn',
        message: `CI workflow declares service(s) (${ciServices.join(', ')}) with no local docker-compose.yml`,
        evidence: specs.filter((s) => s.services.length > 0).map((s) => ({ file: s.source, detail: s.services.join(', ') })),
        fix: `Ensure ${ciServices.join(', ')} are running locally (or add a docker-compose.yml)`,
      });
    }

    if (results.length === 0) {
      return {
        status: 'pass',
        message: `Local Node ${current} aligns with ${specs.map((s) => s.source).join(', ')}`,
        evidence: specs.map((s) => ({ file: s.source, detail: s.versions.join(', ') || s.services.join(', ') })),
      };
    }

    return results;
  },
};
