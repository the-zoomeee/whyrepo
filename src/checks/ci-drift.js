import { satisfiesRange } from '../semver.js';
import { collectNodeRequirements } from './runtime-node.js';

const WORKFLOW_RUNTIME_KEYS = {
  node: ['node-version'],
  python: ['python-version'],
  go: ['go-version'],
  rust: ['rust-version', 'rust-toolchain', 'toolchain'],
  java: ['java-version'],
  dotnet: ['dotnet-version'],
  ruby: ['ruby-version'],
  php: ['php-version'],
};

const DEVCONTAINER_FEATURES = {
  node: /(?:^|\/)node(?:@|$)|\/features\/node\b/i,
  python: /(?:^|\/)python(?:@|$)|\/features\/python\b/i,
  go: /(?:^|\/)go(?:@|$)|\/features\/go\b/i,
  rust: /(?:^|\/)rust(?:@|$)|\/features\/rust\b/i,
  java: /(?:^|\/)java(?:@|$)|\/features\/java\b/i,
  dotnet: /(?:^|\/)(?:dotnet|dotnet-sdk)(?:@|$)|\/features\/dotnet\b/i,
  ruby: /(?:^|\/)ruby(?:@|$)|\/features\/ruby\b/i,
  php: /(?:^|\/)php(?:@|$)|\/features\/php\b/i,
};

function cleanVersionValue(value) {
  const cleaned = value.trim().replace(/^['"]|['"]$/g, '').replace(/,\s*$/, '');
  if (!cleaned || cleaned.includes('${{') || cleaned === 'null') return null;
  return cleaned;
}

/**
 * @param {string} runtime
 * @param {string} pin
 * @param {string} version
 * @param {{rollForward?: string}} [metadata]
 */
function runtimeVersionMatches(runtime, pin, version, metadata = {}) {
  if (runtime === 'dotnet') {
    const pinned = pin.replace(/^v/, '').split('.').map(Number);
    const actual = version.replace(/^v/, '').split('.').map(Number);
    if (pinned.some(Number.isNaN) || actual.some(Number.isNaN)) return true;
    const policy = metadata.rollForward?.toLowerCase() || 'patch';
    const cmp = (a, b) => {
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const left = a[i] ?? 0;
        const right = b[i] ?? 0;
        if (left !== right) return left < right ? -1 : 1;
      }
      return 0;
    };
    if (policy === 'disable') return cmp(actual, pinned) === 0;
    if (policy === 'patch') {
      return actual[0] === pinned[0] && actual[1] === pinned[1] &&
        Math.floor((actual[2] ?? 0) / 100) === Math.floor((pinned[2] ?? 0) / 100) && cmp(actual, pinned) >= 0;
    }
    if (policy === 'latestpatch') {
      return actual[0] === pinned[0] && actual[1] === pinned[1] &&
        Math.floor((actual[2] ?? 0) / 100) === Math.floor((pinned[2] ?? 0) / 100) && cmp(actual, pinned) >= 0;
    }
    if (policy === 'feature' || policy === 'latestfeature') {
      return actual[0] === pinned[0] && actual[1] === pinned[1] && cmp(actual, pinned) >= 0;
    }
    if (policy === 'minor' || policy === 'latestminor') {
      return actual[0] === pinned[0] && cmp(actual, pinned) >= 0;
    }
    return cmp(actual, pinned) >= 0;
  }

  if (runtime === 'go' || runtime === 'rust') {
    const lowerBound = /^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/i.exec(version);
    if (!lowerBound) return true;
    const normalized = `${lowerBound[1]}.${/^\d+$/.test(lowerBound[2] || '') ? lowerBound[2] : '0'}.${/^\d+$/.test(lowerBound[3] || '') ? lowerBound[3] : '0'}`;
    return satisfiesRange(normalized, `>=${pin}`) !== false;
  }
  return satisfiesRange(version, pin) !== false;
}

function collectRuntimePins(repo) {
  /** @type {Record<string, Array<{source: string, value: string, rollForward?: string}>>} */
  const pins = Object.fromEntries(Object.keys(WORKFLOW_RUNTIME_KEYS).map((runtime) => [runtime, []]));
  const add = (runtime, source, value, rollForward) => {
    const normalized = cleanVersionValue(value);
    if (normalized) pins[runtime].push({ source, value: normalized, rollForward });
  };

  const pythonPin = repo.readText('.python-version')?.split(/\r?\n/)[0]?.trim();
  if (pythonPin) add('python', '.python-version', pythonPin);
  const pyproject = repo.readText('pyproject.toml') || '';
  const pythonRange = /requires-python\s*=\s*['"]([^'"]+)['"]/.exec(pyproject)?.[1];
  if (pythonRange) add('python', 'pyproject.toml', pythonRange);

  const goMod = repo.readText('go.mod') || '';
  const goPin = /^\s*go\s+(\d+(?:\.\d+){1,2})/m.exec(goMod)?.[1];
  if (goPin) add('go', 'go.mod', goPin);

  const cargo = repo.readText('Cargo.toml') || '';
  const rustPin = /rust-version\s*=\s*['"]([^'"]+)['"]/.exec(cargo)?.[1];
  if (rustPin) add('rust', 'Cargo.toml', rustPin);
  const rustToolchain = repo.readText('rust-toolchain.toml') || repo.readText('rust-toolchain') || '';
  const rustChannel = /(?:channel\s*=\s*|^)(['"]?)(\d+\.\d+(?:\.\d+)?)(?:['"]?)/m.exec(rustToolchain)?.[2];
  if (rustChannel) add('rust', repo.exists('rust-toolchain.toml') ? 'rust-toolchain.toml' : 'rust-toolchain', rustChannel);

  const javaPin = repo.readText('.java-version')?.split(/\r?\n/)[0]?.trim();
  if (javaPin) add('java', '.java-version', javaPin.match(/\d+(?:\.\d+)*/)?.[0] || javaPin);
  const sdkman = repo.readText('.sdkmanrc') || '';
  const sdkmanJava = /^java\s*=\s*([^\s#]+)/m.exec(sdkman)?.[1];
  if (sdkmanJava) add('java', '.sdkmanrc', sdkmanJava.match(/\d+(?:\.\d+)*/)?.[0] || sdkmanJava);
  const toolVersionsJava = /^java\s+([^\s#]+)/m.exec(repo.readText('.tool-versions') || '')?.[1];
  if (toolVersionsJava) add('java', '.tool-versions', toolVersionsJava.match(/\d+(?:\.\d+)*/)?.[0] || toolVersionsJava);

  const globalJson = repo.readText('global.json') || '';
  try {
    const dotnet = JSON.parse(stripJsonComments(globalJson));
    if (typeof dotnet?.sdk?.version === 'string') {
      add('dotnet', 'global.json', dotnet.sdk.version, dotnet.sdk.rollForward);
    }
  } catch {
    // The existing .NET check reports invalid project configuration; skip comparison here.
  }

  const rubyPin = repo.readText('.ruby-version')?.split(/\r?\n/)[0]?.trim().replace(/^ruby-/, '');
  if (rubyPin) add('ruby', '.ruby-version', rubyPin);

  const phpPin = repo.readText('.php-version')?.split(/\r?\n/)[0]?.trim().replace(/^php-/, '');
  if (phpPin) add('php', '.php-version', phpPin);
  const composer = repo.readText('composer.json') || '';
  try {
    const phpRange = JSON.parse(composer)?.require?.php;
    if (typeof phpRange === 'string') add('php', 'composer.json', phpRange);
  } catch {
    // Malformed Composer manifests are handled by other repository diagnostics.
  }

  return pins;
}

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
 * Parse runtime version and service declarations from a GitHub Actions workflow.
 * @param {string} yaml
 * @returns {{ nodeVersions: string[], runtimeVersions: Record<string, string[]>, services: string[] }}
 */
export function parseWorkflowSpec(yaml) {
  const runtimeVersions = Object.fromEntries(
    Object.keys(WORKFLOW_RUNTIME_KEYS).map((runtime) => [runtime, /** @type {string[]} */ ([])]),
  );
  /** @type {Map<string, string>} */
  const keyToRuntime = new Map();
  for (const [runtime, keys] of Object.entries(WORKFLOW_RUNTIME_KEYS)) {
    for (const key of keys) keyToRuntime.set(key, runtime);
  }
  /** @type {string[]} */
  const services = [];
  let listRuntime = null;
  let listIndent = -1;
  let inServices = false;
  let servicesIndent = -1;
  let svcNameIndent = -1;

  for (const rawLine of yaml.split(/\r?\n/)) {
    const cleaned = rawLine.replace(/\s+#.*$/, '');
    if (!cleaned.trim()) continue;
    const indent = cleaned.search(/\S/);
    const trimmed = cleaned.trim();
    const versionField = /^([A-Za-z0-9-]+)\s*:\s*(.*)$/.exec(trimmed);
    const runtime = versionField ? keyToRuntime.get(versionField[1]) : null;
    if (runtime) {
      listRuntime = null;
      const value = versionField[2].trim();
      if (!value) {
        listRuntime = runtime;
        listIndent = indent;
      } else {
        const values = value.startsWith('[') && value.endsWith(']')
          ? value.slice(1, -1).split(',')
          : [value];
        for (const item of values) {
          const cleanItem = cleanVersionValue(item);
          if (cleanItem && /^v?\d/i.test(cleanItem)) runtimeVersions[runtime].push(cleanItem);
        }
      }
    } else if (listRuntime) {
      if (indent > listIndent && trimmed.startsWith('-')) {
        const cleanItem = cleanVersionValue(trimmed.slice(1));
        if (cleanItem && /^v?\d/i.test(cleanItem)) runtimeVersions[listRuntime].push(cleanItem);
        continue;
      }
      if (indent <= listIndent) listRuntime = null;
    }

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

  for (const versions of Object.values(runtimeVersions)) {
    for (let i = versions.length - 1; i >= 0; i--) {
      if (versions.indexOf(versions[i]) !== i) versions.splice(i, 1);
    }
  }

  return {
    nodeVersions: runtimeVersions.node,
    runtimeVersions,
    services: [...new Set(services)],
  };
}

/**
 * Parse devcontainer runtime versions and forwardPorts.
 * @param {string} raw
 * @returns {{ runtimeVersions: Record<string, string[]>, forwardPorts: number[], image?: string } | null}
 */
export function parseDevcontainer(raw) {
  try {
    const parsed = JSON.parse(stripJsonComments(raw));
    if (!parsed || typeof parsed !== 'object') return null;

    /** @type {Record<string, string[]>} */
    const runtimeVersions = Object.fromEntries(Object.keys(WORKFLOW_RUNTIME_KEYS).map((runtime) => [runtime, []]));
    const image = typeof parsed.image === 'string' ? parsed.image : undefined;
    if (image) {
      const imagePatterns = {
        node: /(?:javascript-node|typescript-node|node)[:/-](?:\d+-)?(\d+(?:\.\d+)?)/i,
        python: /python[:/-](?:\d+-)?(\d+(?:\.\d+)?)/i,
        go: /(?:golang|go)[:/-](?:\d+-)?(\d+(?:\.\d+)?)/i,
        rust: /rust[:/-](?:\d+-)?(\d+(?:\.\d+)?)/i,
        java: /java[:/-](?:\d+-)?(\d+(?:\.\d+)?)/i,
        dotnet: /(?:dotnet|dotnet-sdk)[:/-](?:\d+-)?(\d+(?:\.\d+)?)/i,
        ruby: /ruby[:/-](?:\d+-)?(\d+(?:\.\d+)?)/i,
        php: /php[:/-](?:\d+-)?(\d+(?:\.\d+)?)/i,
      };
      for (const [runtime, pattern] of Object.entries(imagePatterns)) {
        const version = pattern.exec(image)?.[1];
        if (version) runtimeVersions[runtime].push(version);
      }
    }

    if (parsed.features && typeof parsed.features === 'object') {
      for (const [feat, opts] of Object.entries(parsed.features)) {
        for (const [runtime, pattern] of Object.entries(DEVCONTAINER_FEATURES)) {
          if (!pattern.test(feat)) continue;
          const version = opts && typeof opts === 'object' ? opts.version : undefined;
          if (typeof version === 'string' || typeof version === 'number') {
            runtimeVersions[runtime].push(String(version));
          }
        }
      }
    }

    const forwardPorts = Array.isArray(parsed.forwardPorts)
      ? parsed.forwardPorts.map(Number).filter((/** @type {number} */ n) => Number.isInteger(n) && n > 0 && n <= 65535)
      : [];

    return { runtimeVersions, forwardPorts, image };
  } catch {
    return null;
  }
}

/** @type {import('../types.js').CheckPlugin} */
export const ciDriftCheck = {
  id: 'ci-drift',
  title: 'CI & devcontainer alignment',
  category: 'runtime',
  description: 'Compares CI and devcontainer runtime versions for supported ecosystems against repository pins and your local Node.',
  whatItChecks: [
    'Reads GitHub Actions runtime versions, job services, and devcontainer images/features.',
    'Compares Node, Python, Go, Rust, Java, .NET, Ruby, and PHP versions with repository pins.',
    'Warns when your local Node or a declared runtime pin drifts from CI/devcontainer configuration.',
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
    const runtimePins = collectRuntimePins(repo);

    /** @type {Array<{ source: string, runtimeVersions: Record<string, string[]>, services: string[] }>} */
    const specs = [];

    for (const dcFile of ['.devcontainer/devcontainer.json', 'devcontainer.json']) {
      const text = repo.readText(dcFile);
      if (!text) continue;
      const dc = parseDevcontainer(text);
      if (dc && Object.values(dc.runtimeVersions).some((versions) => versions.length > 0)) {
        specs.push({ source: dcFile, runtimeVersions: dc.runtimeVersions, services: [] });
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
      if (Object.values(parsed.runtimeVersions).some((versions) => versions.length > 0) || parsed.services.length > 0) {
        specs.push({ source: rel, runtimeVersions: parsed.runtimeVersions, services: parsed.services });
      }
    }

    if (specs.length === 0) {
      return { status: 'skip', message: 'No supported runtime versions or services declared in CI workflows or devcontainer', evidence: [] };
    }

    /** @type {import('../types.js').CheckResult[]} */
    const results = [];
    const nodeSpecs = specs.filter((spec) => spec.runtimeVersions.node.length > 0);
    const devcontainerNodeSpecs = nodeSpecs.filter((spec) => spec.source.endsWith('devcontainer.json'));
    const workflowNodeSpecs = nodeSpecs.filter((spec) => !spec.source.endsWith('devcontainer.json'));

    for (const spec of devcontainerNodeSpecs) {
      const versions = spec.runtimeVersions.node;
      if (!versions.some((version) => satisfiesRange(current, version) === true)) {
        results.push({
          id: `ci-drift:${spec.source}`,
          title: 'Devcontainer Node drift',
          category: 'runtime',
          status: 'warn',
          message: `Node ${current} differs from ${spec.source} (${versions.join(', ')})`,
          evidence: [{ file: spec.source, detail: `node-version: ${versions.join(', ')}` }],
          fix: `Align your local Node or ${spec.source} (${versions.join(', ')})`,
        });
      }
    }

    if (workflowNodeSpecs.length > 0 && !workflowNodeSpecs.some((spec) =>
      spec.runtimeVersions.node.some((version) => satisfiesRange(current, version) === true))) {
      const primary = workflowNodeSpecs[0];
      const versions = [...new Set(workflowNodeSpecs.flatMap((spec) => spec.runtimeVersions.node))];
      results.push({
        id: `ci-drift:${primary.source}`,
        title: 'CI Node drift',
        category: 'runtime',
        status: 'warn',
        message: `Node ${current} differs from ${primary.source} (${versions.join(', ')})`,
        evidence: workflowNodeSpecs.map((spec) => ({ file: spec.source, detail: `node-version: ${spec.runtimeVersions.node.join(', ')}` })),
        fix: `Align your local Node or ${primary.source} (tested versions: ${versions.join(', ')})`,
        explain: `${primary.source} specifies Node ${versions.join(', ')}, whereas your machine is running Node ${current}.`,
      });
    }

    for (const spec of specs) {
      for (const [runtime, versions] of Object.entries(spec.runtimeVersions)) {
        if (versions.length === 0) continue;
        const pins = runtime === 'node'
          ? repoPins.filter((pin) => pin.source === '.nvmrc' || pin.source === '.node-version')
            .map((pin) => ({ source: pin.source, value: pin.spec }))
          : runtimePins[runtime];
        for (const pin of pins) {
          if (versions.some((version) =>
            runtimeVersionMatches(runtime, pin.value, version, pin) ||
            (!['go', 'rust', 'dotnet'].includes(runtime) && runtimeVersionMatches(runtime, version, pin.value, pin)))) continue;
          results.push({
            id: runtime === 'node' ? 'ci-drift:pin-mismatch' : `ci-drift:pin-mismatch:${runtime}`,
            title: `Repository vs CI ${runtime} pin drift`,
            category: 'runtime',
            status: 'warn',
            message: `${pin.source} (${pin.value}) does not match ${spec.source} (${versions.join(', ')})`,
            evidence: [
              { file: pin.source, detail: pin.value },
              { file: spec.source, detail: versions.join(', ') },
            ],
            fix: `Align ${pin.source} and ${spec.source} so local development and CI use compatible ${runtime} versions`,
          });
        }
      }
    }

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
        message: `Local Node ${current} and repository runtime pins align with ${specs.map((s) => s.source).join(', ')}`,
        evidence: specs.map((spec) => ({
          file: spec.source,
          detail: Object.entries(spec.runtimeVersions)
            .filter(([, versions]) => versions.length > 0)
            .map(([runtime, versions]) => `${runtime}: ${versions.join(', ')}`)
            .join('; ') || spec.services.join(', '),
        })),
      };
    }

    return results;
  },
};
