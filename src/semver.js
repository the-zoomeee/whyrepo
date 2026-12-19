// Dependency-free semver parser and range matcher tailored for Node engines,
// .nvmrc, .node-version, .tool-versions, packageManager, Python/Go/Rust versions.

/**
 * @typedef {{ major: number, minor: number, patch: number, prerelease: string[], raw: string }} ParsedVersion
 */

const SEMVER_RE = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Parse a version string like "v20.11.1", "20.11", "20", or "22.0.0-nightly.1".
 * @param {string} input
 * @returns {ParsedVersion | null}
 */
export function parseVersion(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: match[2] !== undefined ? Number(match[2]) : 0,
    patch: match[3] !== undefined ? Number(match[3]) : 0,
    prerelease: match[4] ? match[4].split('.') : [],
    raw: trimmed.replace(/^v/, ''),
  };
}

/**
 * Extract the first semver-like substring from arbitrary CLI output.
 * @param {string} output
 * @returns {ParsedVersion | null}
 */
export function extractVersion(output) {
  if (!output) return null;
  const match = output.match(/v?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)/);
  if (match) return parseVersion(match[1]);
  const majorOnly = output.match(/\bv?(\d+)\b/);
  return majorOnly ? parseVersion(majorOnly[1]) : null;
}

/**
 * Compare two parsed versions. Returns -1, 0, or 1.
 * @param {ParsedVersion} a
 * @param {ParsedVersion} b
 * @returns {-1 | 0 | 1}
 */
export function compareVersions(a, b) {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) < Number(bi) ? -1 : 1;
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

/**
 * Parse a partial version token (e.g. "20", "20.x", "20.11.*", "20.11.1").
 * @param {string} token
 */
function parsePartial(token) {
  const clean = token.trim().replace(/^v/, '');
  const parts = clean.split('.');
  const isWild = (/** @type {string | undefined} */ p) => p === undefined || p === '*' || p.toLowerCase() === 'x';
  if (parts.length === 0 || isWild(parts[0])) {
    return { major: null, minor: null, patch: null };
  }
  const major = Number(parts[0]);
  if (Number.isNaN(major)) return null;
  const minor = isWild(parts[1]) ? null : Number(parts[1]);
  const patch = isWild(parts[2]) ? null : Number(parts[2]);
  if ((minor !== null && Number.isNaN(minor)) || (patch !== null && Number.isNaN(patch))) {
    return null;
  }
  return { major, minor, patch };
}

/**
 * Check a single comparator token against a parsed version.
 * @param {ParsedVersion} version
 * @param {string} rawComp
 * @returns {boolean}
 */
function matchComparator(version, rawComp) {
  const comp = rawComp.trim();
  if (!comp || comp === '*' || comp.toLowerCase() === 'x') return true;

  // Caret range: ^1.2.3
  if (comp.startsWith('^')) {
    const p = parsePartial(comp.slice(1));
    if (!p || p.major === null) return true;
    const min = { major: p.major, minor: p.minor ?? 0, patch: p.patch ?? 0, prerelease: [], raw: '' };
    if (compareVersions(version, min) < 0) return false;
    if (p.major > 0) {
      return version.major === p.major;
    }
    if (p.minor !== null && p.minor > 0) {
      return version.major === 0 && version.minor === p.minor;
    }
    if (p.patch !== null) {
      return version.major === 0 && version.minor === 0 && version.patch === p.patch;
    }
    return version.major === 0;
  }

  // Tilde range: ~1.2.3
  if (comp.startsWith('~')) {
    const p = parsePartial(comp.slice(1));
    if (!p || p.major === null) return true;
    const min = { major: p.major, minor: p.minor ?? 0, patch: p.patch ?? 0, prerelease: [], raw: '' };
    if (compareVersions(version, min) < 0) return false;
    if (p.minor !== null) {
      return version.major === p.major && version.minor === p.minor;
    }
    return version.major === p.major;
  }

  // Comparison operators
  const opMatch = /^(>=|<=|>|<|=)\s*(.+)$/.exec(comp);
  if (opMatch) {
    const op = opMatch[1];
    const p = parsePartial(opMatch[2]);
    if (!p || p.major === null) return true;
    const target = { major: p.major, minor: p.minor ?? 0, patch: p.patch ?? 0, prerelease: [], raw: '' };
    const cmp = compareVersions(version, target);
    if (op === '>=') return cmp >= 0;
    if (op === '>') {
      if (p.minor === null) return version.major > p.major;
      if (p.patch === null) return version.major > p.major || (version.major === p.major && version.minor > p.minor);
      return cmp > 0;
    }
    if (op === '<=') {
      if (p.minor === null) return version.major <= p.major;
      if (p.patch === null) return version.major < p.major || (version.major === p.major && version.minor <= p.minor);
      return cmp <= 0;
    }
    if (op === '<') return cmp < 0;
    if (op === '=') return matchPartialExact(version, p);
  }

  // Bare version or X-range: "20", "20.11", "20.11.1", "20.x"
  const p = parsePartial(comp);
  if (!p) return false;
  return matchPartialExact(version, p);
}

/**
 * @param {ParsedVersion} v
 * @param {{ major: number | null, minor: number | null, patch: number | null }} p
 */
function matchPartialExact(v, p) {
  if (p.major === null) return true;
  if (v.major !== p.major) return false;
  if (p.minor !== null && v.minor !== p.minor) return false;
  if (p.patch !== null && v.patch !== p.patch) return false;
  return true;
}

/**
 * Check whether a version satisfies a semver range string.
 * Supports: ||, hyphen ranges ("18 - 20"), >=, >, <=, <, =, ^, ~, x/*, bare majors/minors.
 * Returns `null` for non-numeric aliases like "lts/*" or "node" where certainty is low.
 * @param {string} currentVersion
 * @param {string} range
 * @returns {boolean | null}
 */
export function satisfiesRange(currentVersion, range) {
  const version = parseVersion(currentVersion);
  if (!version || !range) return null;

  const trimmed = range.trim();
  // Symbolic LTS / alias references (e.g. .nvmrc containing "lts/*", "lts/iron", "stable")
  if (/^(lts(\/[a-z0-9*-]+)?|stable|node|system|latest|current)$/i.test(trimmed)) {
    return null;
  }

  const orBranches = trimmed.split('||').map((s) => s.trim()).filter(Boolean);
  if (orBranches.length === 0) return null;

  for (const branch of orBranches) {
    // Hyphen range: "18.0.0 - 20.11.0"
    const hyphenMatch = /^(\S+)\s+-\s+(\S+)$/.exec(branch);
    if (hyphenMatch) {
      if (matchComparator(version, `>=${hyphenMatch[1]}`) && matchComparator(version, `<=${hyphenMatch[2]}`)) {
        return true;
      }
      continue;
    }

    // Normalize whitespace after operators: ">= 18" -> ">=18"
    const normalized = branch.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
    const comparators = normalized.split(/\s+/).filter(Boolean);
    if (comparators.length > 0 && comparators.every((c) => matchComparator(version, c))) {
      return true;
    }
  }
  return false;
}

/**
 * Extract a friendly major version number from a version spec (for install hints).
 * @param {string} spec
 * @returns {string | null}
 */
export function extractSuggestedVersion(spec) {
  const match = spec.match(/(\d+(?:\.\d+)?(?:\.\d+)?)/);
  return match ? match[1] : null;
}

/**
 * Known Node.js LTS codename → major version map for helpful .nvmrc hints.
 * @type {Record<string, number>}
 */
export const NODE_LTS_CODENAMES = {
  argon: 4,
  boron: 6,
  carbon: 8,
  dubnium: 10,
  erbium: 12,
  fermium: 14,
  gallium: 16,
  hydrogen: 18,
  iron: 20,
  jod: 22,
  krypton: 24,
};
