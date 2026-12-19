import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const CONFIG_FILENAMES = [
  'whyrepo.config.mjs',
  'whyrepo.config.js',
  'whyrepo.config.cjs',
];

/**
 * Load optional whyrepo config files from the target repo root.
 * - `whyrepo.config.json` is ALWAYS loaded (declarative, no code execution).
 * - `whyrepo.config.{mjs,js,cjs}` executes repo code, so it is only loaded with `--trust-config`
 *   (merged on top of the JSON config); otherwise a clear warning says it was skipped.
 *
 * @param {string} rootDir
 * @param {{ trustConfig?: boolean }} [options]
 * @returns {Promise<{ config: import('./types.js').WhyRepoConfig, configFile: string | null, warning?: string }>}
 */
export async function loadConfig(rootDir, options = {}) {
  /** @type {string[]} */
  const files = [];
  /** @type {string[]} */
  const warnings = [];
  /** @type {Record<string, any>} */
  let base = {};

  // 1. Declarative JSON config: always loaded (no code execution).
  const jsonPath = path.join(rootDir, 'whyrepo.config.json');
  if (fs.existsSync(jsonPath)) {
    files.push('whyrepo.config.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      if (parsed && typeof parsed === 'object') base = parsed;
    } catch (err) {
      const e = /** @type {Error} */ (err);
      warnings.push(`Failed to parse whyrepo.config.json: ${e.message}`);
    }
  }

  // 2. JS config: only executed with --trust-config, and merged on top of the JSON config.
  for (const filename of CONFIG_FILENAMES) {
    const full = path.join(rootDir, filename);
    if (!fs.existsSync(full)) continue;
    files.push(filename);

    if (!options.trustConfig) {
      warnings.push(
        `Found ${filename}, but skipped executing it because repos may be untrusted. Pass --trust-config to load JS config & custom checks (or use whyrepo.config.json for declarative rules).`
      );
      break;
    }

    try {
      const mod = await import(pathToFileURL(full).href);
      const cfg = mod.default ?? mod;
      if (cfg && typeof cfg === 'object') base = mergeConfigs(base, cfg);
    } catch (err) {
      const e = /** @type {Error} */ (err);
      warnings.push(`Failed to load ${filename}: ${e.message}`);
    }
    break;
  }

  return {
    config: /** @type {any} */ (base),
    configFile: files.length > 0 ? files.join(', ') : null,
    ...(warnings.length > 0 ? { warning: warnings.join(' ') } : {}),
  };
}

/**
 * Merge a JS config on top of a JSON config: arrays are concatenated (without duplicates),
 * plain objects are shallow-merged, and any other value from the JS config wins.
 * @param {Record<string, any>} a
 * @param {Record<string, any>} b
 * @returns {Record<string, any>}
 */
function mergeConfigs(a, b) {
  /** @type {Record<string, any>} */
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const prev = out[key];
    if (Array.isArray(prev) && Array.isArray(value)) {
      out[key] = [...prev, ...value.filter((v) => !prev.includes(v))];
    } else if (
      prev && value && typeof prev === 'object' && typeof value === 'object' &&
      !Array.isArray(prev) && !Array.isArray(value)
    ) {
      out[key] = { ...prev, ...value };
    } else {
      out[key] = value;
    }
  }
  return out;
}

export const STARTER_JSON_CONFIG = JSON.stringify(
  {
    ignore: [],
    severityOverrides: {},
    ports: [],
    envTemplates: ['.env.example'],
    placeholderSeverity: 'warn',
  },
  null,
  2
) + '\n';

export const STARTER_JS_CONFIG = `/** @type {import('whyrepo').WhyRepoConfig} */
export default {
  // Silence noisy checks or specific tool inferences (e.g. "required-tools:jq", "ports:3000")
  ignore: [],

  // Override severity per check ID ("warn" | "fail" | "skip")
  severityOverrides: {},

  // Extra local ports to check beyond docker-compose & scripts
  ports: [
    // { port: 3000, label: 'web dev server' },
  ],

  // Add custom repository-specific checks (loaded when running with --trust-config)
  customChecks: [
    // {
    //   id: 'custom-license',
    //   title: 'License file',
    //   category: 'custom',
    //   description: 'Ensures LICENSE exists',
    //   detect: () => true,
    //   run: async ({ repo }) =>
    //     repo.exists('LICENSE')
    //       ? { status: 'pass', message: 'LICENSE present' }
    //       : { status: 'warn', message: 'Missing LICENSE file', fix: 'Add a LICENSE file' },
    // },
  ],
};
`;
