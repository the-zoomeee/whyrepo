import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN_CHECKS } from './checks/index.js';
import { loadConfig } from './config.js';
import { createRepoContext, findNestedProjects, summarizeTopLevel } from './repo.js';
import { createSafeRunner } from './runner.js';

function readToolVersion() {
  try {
    const pkgUrl = new URL('../package.json', import.meta.url);
    return JSON.parse(fs.readFileSync(pkgUrl, 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const TOOL_VERSION = readToolVersion();
export const SCHEMA_VERSION = '1.0';

/**
 * Normalize a single outcome or full CheckResult into a complete CheckResult.
 * @param {import('./types.js').CheckPlugin} plugin
 * @param {import('./types.js').SingleCheckOutcome | import('./types.js').CheckResult} item
 * @param {number} durationMs
 * @returns {import('./types.js').CheckResult}
 */
function normalizeResult(plugin, item, durationMs) {
  const r = /** @type {import('./types.js').CheckResult} */ (item);
  return {
    id: r.id || plugin.id,
    title: r.title || plugin.title,
    category: r.category || plugin.category,
    status: r.status,
    message: r.message,
    evidence: Array.isArray(r.evidence) ? r.evidence : [],
    fix: r.fix,
    explain: r.explain,
    details: r.details,
    durationMs: r.durationMs ?? durationMs,
  };
}

/**
 * Determine whether a check ID or category matches any ignore pattern.
 * Supports exact match ("ports:5432"), prefix match ("ports" ignores "ports:5432"),
 * or category match ("tools").
 * @param {import('./types.js').CheckResult} result
 * @param {Set<string>} ignoreSet
 */
function isIgnored(result, ignoreSet) {
  const id = result.id.toLowerCase();
  const baseId = id.split(':')[0];
  const cat = result.category.toLowerCase();
  return ignoreSet.has(id) || ignoreSet.has(baseId) || ignoreSet.has(cat);
}

/**
 * @typedef {{
 *   cwd?: string,
 *   only?: string[],
 *   skip?: string[],
 *   trustConfig?: boolean,
 *   config?: import('./types.js').WhyRepoConfig,
 *   runner?: import('./types.js').SafeRunner,
 *   platform?: import('./types.js').Platform,
 *   env?: Record<string, string | undefined>,
 *   nodeVersion?: string,
 *   checks?: import('./types.js').CheckPlugin[],
 * }} RunDoctorOptions
 */

/**
 * Run whyrepo diagnostics against a target directory.
 * @param {RunDoctorOptions} [options]
 * @returns {Promise<{ report: import('./types.js').DoctorReport, warnings: string[] }>}
 */
export async function runDoctor(options = {}) {
  const startAll = Date.now();
  const root = path.resolve(options.cwd ?? process.cwd());
  /** @type {string[]} */
  const warnings = [];

  const loaded = options.config
    ? { config: options.config, configFile: null }
    : await loadConfig(root, { trustConfig: options.trustConfig });

  if (loaded.warning) warnings.push(loaded.warning);

  const config = loaded.config;
  /** @type {import('./types.js').Platform} */
  const platform = options.platform ?? (process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux');
  const env = options.env ?? process.env;
  const nodeVersion = options.nodeVersion ?? process.version;
  const runner = options.runner ?? createSafeRunner(platform, env);
  const repo = createRepoContext(root, { platform, env, config });

  const allChecks = [
    ...(options.checks ?? BUILTIN_CHECKS),
    ...(Array.isArray(config.customChecks) ? config.customChecks : []),
  ];

  const onlySet = options.only && options.only.length > 0
    ? new Set(options.only.map((x) => x.trim().toLowerCase()).filter(Boolean))
    : null;
  const skipSet = new Set([
    ...(options.skip ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean),
  ]);
  const ignoreSet = new Set((config.ignore ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean));
  const overrides = config.severityOverrides ?? {};

  /** @type {import('./types.js').CheckResult[]} */
  const results = [];

  for (const plugin of allChecks) {
    const idLower = plugin.id.toLowerCase();
    const catLower = plugin.category.toLowerCase();
    if (onlySet && !onlySet.has(idLower) && !onlySet.has(catLower)) continue;
    if (skipSet.has(idLower) || skipSet.has(catLower)) continue;
    if (ignoreSet.has(idLower) || ignoreSet.has(catLower)) continue;

    let applies = false;
    try {
      applies = await plugin.detect(repo);
    } catch (err) {
      const e = /** @type {Error} */ (err);
      results.push({
        id: plugin.id,
        title: plugin.title,
        category: plugin.category,
        status: 'warn',
        message: `Failed to detect applicability: ${e.message}`,
        evidence: [],
      });
      continue;
    }

    if (!applies) continue;

    const t0 = Date.now();
    try {
      const raw = await plugin.run({ repo, runner, config, nodeVersion });
      const elapsed = Date.now() - t0;
      const items = Array.isArray(raw) ? raw : [raw];
      for (const item of items) {
        let normalized = normalizeResult(plugin, item, elapsed);
        if (isIgnored(normalized, ignoreSet)) continue;

        const override = overrides[normalized.id] ?? overrides[plugin.id];
        if (override && normalized.status !== 'pass') {
          normalized = { ...normalized, status: override };
        }
        results.push(normalized);
      }
    } catch (err) {
      const e = /** @type {Error} */ (err);
      results.push({
        id: plugin.id,
        title: plugin.title,
        category: plugin.category,
        status: 'warn',
        message: `Check crashed safely: ${e.message}`,
        evidence: [],
        durationMs: Date.now() - t0,
      });
    }
  }

  const summary = {
    pass: 0,
    warn: 0,
    fail: 0,
    skip: 0,
    total: results.length,
    durationMs: Date.now() - startAll,
  };
  for (const r of results) {
    if (r.status === 'pass') summary.pass++;
    else if (r.status === 'warn') summary.warn++;
    else if (r.status === 'fail') summary.fail++;
    else summary.skip++;
  }

  const pkgName = typeof repo.packageJson?.name === 'string' ? repo.packageJson.name : path.basename(root);
  const nestedProjects = results.length === 0 ? findNestedProjects(root) : [];
  const topLevelSummary = results.length === 0 ? summarizeTopLevel(root) : undefined;

  /** @type {import('./types.js').DoctorReport} */
  const report = {
    schemaVersion: SCHEMA_VERSION,
    toolVersion: TOOL_VERSION,
    generatedAt: new Date().toISOString(),
    repo: {
      name: pkgName,
      path: root,
      workspaces: repo.workspaces.length,
      lockfiles: repo.lockfiles,
      composeFiles: repo.composeFiles,
      nestedProjects,
      topLevelSummary,
    },
    system: {
      platform,
      arch: process.arch,
      nodeVersion: nodeVersion.replace(/^v/, ''),
    },
    summary,
    results,
    configFile: loaded.configFile,
  };

  return { report, warnings };
}

/**
 * Look up a check plugin by exact or prefix ID.
 * @param {string} id
 * @param {import('./types.js').CheckPlugin[]} [extraChecks]
 * @returns {import('./types.js').CheckPlugin | null}
 */
export function findCheckById(id, extraChecks = []) {
  const target = id.trim().toLowerCase();
  const base = target.split(':')[0];
  const all = [...BUILTIN_CHECKS, ...extraChecks];
  return (
    all.find((c) => c.id.toLowerCase() === target) ??
    all.find((c) => c.id.toLowerCase() === base) ??
    all.find((c) => c.id.toLowerCase().includes(target)) ??
    null
  );
}
