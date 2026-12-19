import fs from 'node:fs';
import path from 'node:path';

const NATIVE_ADDON_PACKAGES = [
  'better-sqlite3',
  'bcrypt',
  'sharp',
  'canvas',
  'sqlite3',
  'node-gyp',
  're2',
  'cpu-features',
];

/**
 * Inspect magic header bytes of a native `.node` addon binary to identify its OS format.
 * @param {string} filePath
 * @returns {'win32' | 'linux' | 'darwin' | 'unknown'}
 */
export function detectBinaryOs(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, buf, 0, 4, 0);
    if (bytesRead < 4) return 'unknown';

    // PE / COFF ("MZ") -> Windows
    if (buf[0] === 0x4d && buf[1] === 0x5a) return 'win32';
    // ELF (0x7F 'E' 'L' 'F') -> Linux
    if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return 'linux';
    // Mach-O (32/64/fat) -> macOS
    const magicBE = buf.readUInt32BE(0);
    const magicLE = buf.readUInt32LE(0);
    if (
      magicBE === 0xfeedface || magicBE === 0xfeedfacf || magicBE === 0xcafebabe ||
      magicLE === 0xfeedface || magicLE === 0xfeedfacf || magicLE === 0xcafebabe
    ) {
      return 'darwin';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Bounded scan inside node_modules for `.node` native addons (stops after 40 files or depth 5).
 * @param {string} nodeModulesDir
 * @returns {string[]}
 */
function findNativeNodeAddons(nodeModulesDir) {
  /** @type {string[]} */
  const hits = [];

  /**
   * @param {string} dir
   * @param {number} depth
   */
  const walk = (dir, depth) => {
    if (depth > 5 || hits.length >= 20) return;
    /** @type {import('node:fs').Dirent[]} */
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (hits.length >= 20) return;
      if (entry.name === '.cache' || entry.name === '.bin') continue;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.node')) {
        // Ignore cross-platform prebuilds folders that intentionally ship all OS binaries
        const normalized = full.replace(/\\/g, '/');
        if (!normalized.includes('/prebuilds/')) {
          hits.push(full);
        }
      } else if (entry.isDirectory()) {
        walk(full, depth + 1);
      }
    }
  };

  walk(nodeModulesDir, 1);
  return hits;
}

/** @type {import('../types.js').CheckPlugin} */
export const platformCompatCheck = {
  id: 'platform-compat',
  title: 'Platform & native compatibility',
  category: 'environment',
  description: 'Checks for WSL/cross-OS native binaries in node_modules, native addon build tools, and Windows Git traps.',
  whatItChecks: [
    'Reads the 4-byte binary header of compiled .node addons in node_modules to detect Linux/macOS/Windows mismatches (e.g. WSL vs Windows).',
    'When native-addon packages (sharp, bcrypt, better-sqlite3, etc.) are declared without node_modules, checks for Python / C++ build tools.',
    'On Windows monorepos with .git, checks whether git core.longpaths is enabled.',
  ],
  detect(repo) {
    return Boolean(repo.packageJson || repo.exists('node_modules'));
  },
  async run(ctx) {
    const { repo, runner } = ctx;
    /** @type {import('../types.js').CheckResult[]} */
    const results = [];

    // 1. Cross-OS native .node binary mismatch check
    if (repo.exists('node_modules')) {
      const addons = findNativeNodeAddons(path.join(repo.root, 'node_modules'));
      /** @type {Array<{ file: string, binOs: string }>} */
      const mismatched = [];
      for (const full of addons) {
        const binOs = detectBinaryOs(full);
        if (binOs !== 'unknown' && binOs !== repo.platform) {
          mismatched.push({
            file: path.relative(repo.root, full).replace(/\\/g, '/'),
            binOs,
          });
        }
      }
      if (mismatched.length > 0) {
        const reinstall = repo.platform === 'win32'
          ? 'Remove-Item -Recurse -Force node_modules; npm install'
          : 'rm -rf node_modules && npm install';
        results.push({
          id: 'platform-compat:cross-os-addons',
          title: 'Cross-OS native binaries',
          category: 'environment',
          status: 'fail',
          message: `node_modules contains ${mismatched[0].binOs} native addon(s) on ${repo.platform} (${mismatched[0].file})`,
          evidence: mismatched.slice(0, 4).map((m) => ({ file: m.file, detail: `compiled for ${m.binOs}` })),
          fix: reinstall,
          explain:
            'Dependencies were likely installed inside a different OS environment (such as WSL/Docker Linux vs Windows) and cannot load on this host.',
        });
      }
    } else if (repo.packageJson) {
      // 2. Native build toolchain check when node_modules isn't installed yet
      const allDeps = new Set([
        ...Object.keys(/** @type {Record<string, unknown>} */ (repo.packageJson.dependencies || {})),
        ...Object.keys(/** @type {Record<string, unknown>} */ (repo.packageJson.devDependencies || {})),
      ]);
      const nativeDeps = NATIVE_ADDON_PACKAGES.filter((d) => allDeps.has(d));
      if (nativeDeps.length > 0) {
        const hasPython = Boolean(runner.findOnPath('python3') || runner.findOnPath('python'));
        const hasCompiler = repo.platform === 'win32'
          ? Boolean(runner.findOnPath('cl') || runner.findOnPath('gcc'))
          : repo.platform === 'darwin'
            ? Boolean(runner.findOnPath('clang') || runner.findOnPath('cc'))
            : Boolean(runner.findOnPath('g++') || runner.findOnPath('gcc') || runner.findOnPath('cc'));

        if (!hasPython || !hasCompiler) {
          const missingTools = [!hasPython && 'python', !hasCompiler && (repo.platform === 'win32' ? 'C++ compiler (VS Build Tools)' : 'C++ compiler')].filter(Boolean);
          const fix = repo.platform === 'win32'
            ? 'Install Python + Visual Studio Build Tools (Desktop development with C++) if prebuilds fail'
            : repo.platform === 'darwin'
              ? 'xcode-select --install'
              : 'sudo apt install build-essential python3';
          results.push({
            id: 'platform-compat:native-tools',
            title: 'Native addon build tools',
            category: 'environment',
            status: 'warn',
            message: `Repo uses native package(s) (${nativeDeps.join(', ')}) and ${missingTools.join(' / ')} not on PATH`,
            evidence: [{ file: 'package.json', detail: nativeDeps.join(', ') }],
            fix,
            explain:
              'Most native packages download prebuilt binaries, but if your Node/OS combo has no prebuild, node-gyp will need Python and a C++ compiler.',
          });
        }
      }
    }

    // 3. Windows-specific Git longpaths check on monorepos
    if (repo.platform === 'win32' && repo.exists('.git') && repo.workspaces.length > 0) {
      const lp = await runner.run('git', ['config', '--get', 'core.longpaths'], { cwd: repo.root });
      if (!lp.ok || lp.stdout.trim().toLowerCase() !== 'true') {
        results.push({
          id: 'platform-compat:git-longpaths',
          title: 'Git longpaths (Windows)',
          category: 'environment',
          status: 'warn',
          message: 'Git core.longpaths is not enabled on Windows (can fail on deep monorepo paths)',
          evidence: [{ file: '.git', detail: `${repo.workspaces.length} workspaces` }],
          fix: 'git config --global core.longpaths true',
          explain:
            'Windows has a 260-character path limit by default for Git unless core.longpaths is set to true.',
        });
      }
    }

    if (results.length === 0) {
      return { status: 'skip', message: 'No platform compatibility issues detected', evidence: [] };
    }
    return results;
  },
};
