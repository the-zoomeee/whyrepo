import fs from 'node:fs';
import path from 'node:path';

export const KNOWN_LOCKFILES = [
  'pnpm-lock.yaml',
  'yarn.lock',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'bun.lock',
  'bun.lockb',
];

export const KNOWN_COMPOSE_FILES = [
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  'docker-compose.dev.yml',
  'docker-compose.dev.yaml',
  'compose.dev.yml',
  'compose.dev.yaml',
];

export const DEFAULT_ENV_TEMPLATES = [
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
];

export const DEFAULT_ENV_FILES = [
  '.env',
  '.env.local',
  '.env.development',
  '.env.development.local',
];

/**
 * Expand simple glob patterns like "packages/*" or "apps/*" for workspace discovery.
 * @param {string} root
 * @param {string[]} patterns
 * @returns {import('./types.js').WorkspaceInfo[]}
 */
function discoverWorkspaces(root, patterns) {
  /** @type {import('./types.js').WorkspaceInfo[]} */
  const found = [];
  const seen = new Set();

  for (const rawPattern of patterns) {
    const pattern = rawPattern.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!pattern || pattern.startsWith('!')) continue;

    /** @type {string[]} */
    let candidateDirs = [];
    if (pattern.endsWith('/*')) {
      const parent = path.join(root, pattern.slice(0, -2));
      try {
        for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
          if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
            candidateDirs.push(path.join(parent, entry.name));
          }
        }
      } catch {
        // parent doesn't exist
      }
    } else if (!pattern.includes('*')) {
      candidateDirs.push(path.join(root, pattern));
    } else {
      // Handle basic two-level globs like "packages/*/*"
      const parts = pattern.split('/');
      candidateDirs = [root];
      for (const part of parts) {
        /** @type {string[]} */
        const next = [];
        for (const dir of candidateDirs) {
          if (part === '*') {
            try {
              for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
                  next.push(path.join(dir, entry.name));
                }
              }
            } catch {
              // ignore
            }
          } else {
            const p = path.join(dir, part);
            if (fs.existsSync(p)) next.push(p);
          }
        }
        candidateDirs = next;
      }
    }

    for (const dir of candidateDirs) {
      const pkgPath = path.join(dir, 'package.json');
      if (!fs.existsSync(pkgPath) || seen.has(dir)) continue;
      seen.add(dir);
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const relPath = path.relative(root, dir).replace(/\\/g, '/');
        found.push({
          name: typeof pkg.name === 'string' ? pkg.name : relPath,
          path: dir,
          relPath,
          packageJson: pkg,
        });
      } catch {
        // malformed package.json ignored here
      }
    }
  }

  return found.slice(0, 100);
}

const PROJECT_MARKERS = [
  'package.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'package-lock.json',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  '.env.example',
  '.nvmrc',
  '.node-version',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
];

const SKIP_SCAN_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'target', '.venv', 'venv', '__pycache__']);

/**
 * Search up to depth 2 for nested project directories (common after extracting GitHub ZIPs
 * or inside multi-app repos without a root package.json).
 * @param {string} root
 * @returns {import('./types.js').NestedProject[]}
 */
export function findNestedProjects(root) {
  /** @type {import('./types.js').NestedProject[]} */
  const found = [];

  /**
   * @param {string} dir
   * @param {number} depth
   */
  const scan = (dir, depth) => {
    if (depth > 2 || found.length >= 10) return;
    /** @type {import('node:fs').Dirent[]} */
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || SKIP_SCAN_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const markers = PROJECT_MARKERS.filter((m) => fs.existsSync(path.join(full, m)));
      if (markers.length > 0) {
        found.push({
          relPath: path.relative(root, full).replace(/\\/g, '/'),
          markers: markers.slice(0, 4),
        });
      } else {
        scan(full, depth + 1);
      }
    }
  };

  scan(root, 1);
  return found;
}

/**
 * Summarize top-level entries for helpful empty-state diagnostics.
 * @param {string} root
 * @returns {string}
 */
export function summarizeTopLevel(root) {
  try {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    if (entries.length === 0) return 'directory is empty';
    const dirs = entries.filter((e) => e.isDirectory()).length;
    const files = entries.filter((e) => e.isFile());
    const exts = [...new Set(files.map((f) => path.extname(f.name).toLowerCase() || f.name))].slice(0, 6);
    const parts = [];
    if (files.length > 0) parts.push(`${files.length} file${files.length === 1 ? '' : 's'} (${exts.join(', ')})`);
    if (dirs > 0) parts.push(`${dirs} folder${dirs === 1 ? '' : 's'}`);
    return parts.join(', ');
  } catch {
    return '';
  }
}

/**
 * Parse `packages:` entries from pnpm-workspace.yaml without a YAML dependency.
 * @param {string} text
 * @returns {string[]}
 */
function parsePnpmWorkspacePackages(text) {
  /** @type {string[]} */
  const patterns = [];
  let inPackages = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trimEnd();
    if (!line.trim()) continue;
    if (/^packages\s*:\s*$/.test(line.trim())) {
      inPackages = true;
      continue;
    }
    if (inPackages) {
      const itemMatch = /^\s*-\s*(['"]?)([^'"]+)\1\s*$/.exec(line);
      if (itemMatch) {
        patterns.push(itemMatch[2].trim());
      } else if (!/^\s/.test(line)) {
        break;
      }
    }
  }
  return patterns;
}

/**
 * Create a cached, read-only RepoContext for the target directory.
 * @param {string} rootDir
 * @param {{ platform?: import('./types.js').Platform, env?: Record<string, string | undefined>, config?: import('./types.js').WhyRepoConfig }} [options]
 * @returns {import('./types.js').RepoContext}
 */
export function createRepoContext(rootDir, options = {}) {
  const root = path.resolve(rootDir);
  /** @type {import('./types.js').Platform} */
  const platform = options.platform ?? (process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux');
  const env = options.env ?? process.env;
  const config = options.config ?? {};

  /** @type {Map<string, string | null>} */
  const textCache = new Map();
  /** @type {Map<string, unknown>} */
  const jsonCache = new Map();

  const resolve = (/** @type {string} */ relPath) => path.resolve(root, relPath);

  /** @param {string} relPath */
  const exists = (relPath) => {
    try {
      return fs.existsSync(resolve(relPath));
    } catch {
      return false;
    }
  };

  /** @param {string} relPath */
  const readText = (relPath) => {
    const key = relPath.replace(/\\/g, '/');
    if (textCache.has(key)) return textCache.get(key) ?? null;
    try {
      const full = resolve(relPath);
      if (!fs.statSync(full).isFile()) {
        textCache.set(key, null);
        return null;
      }
      const content = fs.readFileSync(full, 'utf8');
      textCache.set(key, content);
      return content;
    } catch {
      textCache.set(key, null);
      return null;
    }
  };

  /** @param {string} relPath */
  const readJson = (relPath) => {
    const key = relPath.replace(/\\/g, '/');
    if (jsonCache.has(key)) return /** @type {any} */ (jsonCache.get(key));
    const text = readText(relPath);
    if (text === null) {
      jsonCache.set(key, null);
      return null;
    }
    try {
      const parsed = JSON.parse(text);
      jsonCache.set(key, parsed);
      return parsed;
    } catch {
      jsonCache.set(key, null);
      return null;
    }
  };

  /** @param {string} relPath */
  const statMtime = (relPath) => {
    try {
      return fs.statSync(resolve(relPath)).mtimeMs;
    } catch {
      return null;
    }
  };

  /** @param {string} [relPath] */
  const listDir = (relPath = '.') => {
    try {
      return fs.readdirSync(resolve(relPath));
    } catch {
      return [];
    }
  };

  /**
   * Find the 1-based line number of the first match in a text file.
   * @param {string} relPath
   * @param {string | RegExp} pattern
   * @returns {number | undefined}
   */
  const findLine = (relPath, pattern) => {
    const text = readText(relPath);
    if (!text) return undefined;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (typeof pattern === 'string' ? lines[i].includes(pattern) : pattern.test(lines[i])) {
        return i + 1;
      }
    }
    return undefined;
  };

  const packageJson = /** @type {Record<string, unknown> | null} */ (readJson('package.json'));

  // Discover workspaces from package.json and pnpm-workspace.yaml
  /** @type {string[]} */
  let workspacePatterns = [];
  if (packageJson?.workspaces) {
    if (Array.isArray(packageJson.workspaces)) {
      workspacePatterns = packageJson.workspaces.filter((x) => typeof x === 'string');
    } else if (
      typeof packageJson.workspaces === 'object' &&
      packageJson.workspaces !== null &&
      Array.isArray(/** @type {any} */ (packageJson.workspaces).packages)
    ) {
      workspacePatterns = /** @type {any} */ (packageJson.workspaces).packages.filter((/** @type {any} */ x) => typeof x === 'string');
    }
  }
  const pnpmWsText = readText('pnpm-workspace.yaml');
  if (pnpmWsText) {
    workspacePatterns.push(...parsePnpmWorkspacePackages(pnpmWsText));
  }
  const workspaces = workspacePatterns.length > 0 ? discoverWorkspaces(root, [...new Set(workspacePatterns)]) : [];

  const lockfiles = KNOWN_LOCKFILES.filter((f) => exists(f));
  const composeFiles = KNOWN_COMPOSE_FILES.filter((f) => exists(f));
  const envTemplates = (config.envTemplates ?? DEFAULT_ENV_TEMPLATES).filter((f) => exists(f));
  const envFiles = (config.envFiles ?? DEFAULT_ENV_FILES).filter((f) => exists(f));

  return {
    root,
    platform,
    env,
    exists,
    readText,
    readJson,
    statMtime,
    listDir,
    findLine,
    packageJson,
    workspaces,
    lockfiles,
    composeFiles,
    envTemplates,
    envFiles,
  };
}
