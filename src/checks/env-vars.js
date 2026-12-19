/**
 * Parse a .env file into key metadata ONLY (values are validated in memory
 * for emptiness, placeholders, and basic port/URL syntax, and are NEVER
 * returned, logged, or stored in output).
 * @param {string} text
 * @returns {{
 *   entries: Array<{ key: string, line: number, isEmpty: boolean, isPlaceholder: boolean, formatIssue?: string }>,
 *   duplicates: Array<{ key: string, line: number }>,
 * }}
 */
export function parseEnvFileDetailed(text) {
  /** @type {Array<{ key: string, line: number, isEmpty: boolean, isPlaceholder: boolean, formatIssue?: string }>} */
  const entries = [];
  /** @type {Array<{ key: string, line: number }>} */
  const duplicates = [];
  const seen = new Set();
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) continue;

    const withoutExport = raw.replace(/^export\s+/, '');
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let valuePart = withoutExport.slice(eqIndex + 1).trim();
    if (!valuePart.startsWith('"') && !valuePart.startsWith("'")) {
      const hashIdx = valuePart.indexOf(' #');
      if (hashIdx >= 0) valuePart = valuePart.slice(0, hashIdx).trim();
    } else if (
      (valuePart.startsWith('"') && valuePart.endsWith('"') && valuePart.length >= 2) ||
      (valuePart.startsWith("'") && valuePart.endsWith("'") && valuePart.length >= 2)
    ) {
      valuePart = valuePart.slice(1, -1).trim();
    }

    const isEmpty = valuePart.length === 0;
    const isPlaceholder = !isEmpty && isLikelyPlaceholder(valuePart);
    const formatIssue = !isEmpty && !isPlaceholder ? validateEnvValueFormat(key, valuePart) : undefined;

    if (seen.has(key)) {
      duplicates.push({ key, line: i + 1 });
    } else {
      seen.add(key);
      entries.push({ key, line: i + 1, isEmpty, isPlaceholder, formatIssue });
    }
  }

  return { entries, duplicates };
}

/**
 * Backward-compatible wrapper returning deduplicated key entries.
 * @param {string} text
 */
export function parseEnvKeys(text) {
  return parseEnvFileDetailed(text).entries;
}

/**
 * Detect common placeholder values (without ever exposing the value itself).
 * @param {string} val
 * @returns {boolean}
 */
function isLikelyPlaceholder(val) {
  return /^(your[_-]|<[^>]+>|replace[_-]?me|change[_-]?me|todo\b|xxx+|placeholder|sk[-_]test[-_]?\.\.\.|example[_-]?key)/i.test(val);
}

/**
 * Validate format of well-known env var shapes strictly in memory (never returns the value).
 * @param {string} key
 * @param {string} val
 * @returns {string | undefined}
 */
function validateEnvValueFormat(key, val) {
  // Allow shell variable interpolation like ${PORT}
  if (/\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/.test(val)) return undefined;

  if (key === 'PORT' || key.endsWith('_PORT')) {
    if (!/^\d+$/.test(val)) return 'expected integer port';
    const n = Number(val);
    if (n < 1 || n > 65535) return 'port out of range (1-65535)';
    return undefined;
  }

  if (key.endsWith('_URL') || key.endsWith('_URI')) {
    // Only validate strings that attempt to look like URLs/connections; skip relative path overrides if any
    if (val.startsWith('/')) return undefined;
    try {
      const parsed = new URL(val);
      if (!parsed.protocol) return 'invalid URL';
    } catch {
      return 'invalid URL format';
    }
  }

  return undefined;
}

/** @type {import('../types.js').CheckPlugin} */
export const envVarsCheck = {
  id: 'env-vars',
  title: 'Environment variables',
  category: 'environment',
  description: 'Compares keys in .env.example / .env.sample / .env.template against local .env files and shell environment, and checks port/URL syntax (values are never printed).',
  whatItChecks: [
    'Reads .env.example, .env.sample, .env.template, and .env.dist (configurable via whyrepo.config).',
    'Checks keys against .env, .env.local, .env.development, .env.development.local, and current process.env.',
    'Flags missing keys, empty or placeholder values, duplicate keys, and malformed *_PORT / *_URL values.',
    'Security guarantee: secret values are NEVER printed, serialized to JSON, or included in reports.',
  ],
  detect(repo) {
    return repo.envTemplates.length > 0 || repo.envFiles.length > 0;
  },
  async run(ctx) {
    const { repo, config } = ctx;

    // Even if there's no .env.example, still check local .env files for duplicates / format issues
    /** @type {Map<string, { isEmpty: boolean, isPlaceholder: boolean, formatIssue?: string, source: string }>} */
    const localState = new Map();
    /** @type {Array<{ key: string, file: string, line: number }>} */
    const duplicateHits = [];
    /** @type {Array<{ key: string, file: string, line: number, issue: string }>} */
    const formatHits = [];

    for (const file of repo.envFiles) {
      const text = repo.readText(file);
      if (!text) continue;
      const parsed = parseEnvFileDetailed(text);
      for (const dup of parsed.duplicates) {
        duplicateHits.push({ key: dup.key, file, line: dup.line });
      }
      for (const entry of parsed.entries) {
        if (entry.formatIssue) {
          formatHits.push({ key: entry.key, file, line: entry.line, issue: entry.formatIssue });
        }
        const existing = localState.get(entry.key);
        if (!existing || (!entry.isEmpty && existing.isEmpty) || (!entry.isPlaceholder && existing.isPlaceholder)) {
          localState.set(entry.key, {
            isEmpty: entry.isEmpty,
            isPlaceholder: entry.isPlaceholder,
            formatIssue: entry.formatIssue,
            source: file,
          });
        }
      }
    }

    if (repo.envTemplates.length === 0) {
      if (duplicateHits.length === 0 && formatHits.length === 0) {
        return { status: 'skip', message: 'No .env template file to validate against', evidence: [] };
      }
      const msgs = [];
      if (formatHits.length > 0) msgs.push(`malformed value for ${formatHits.map((f) => `${f.key} (${f.issue})`).join(', ')}`);
      if (duplicateHits.length > 0) msgs.push(`duplicate key(s): ${duplicateHits.map((d) => d.key).join(', ')}`);
      return {
        status: 'warn',
        message: `Local env issue(s): ${msgs.join('; ')}`,
        evidence: [
          ...formatHits.map((f) => ({ file: f.file, line: f.line, detail: `${f.key}: ${f.issue}` })),
          ...duplicateHits.map((d) => ({ file: d.file, line: d.line, detail: `duplicate ${d.key}` })),
        ],
        fix: `Review ${repo.envFiles.join(', ')}`,
      };
    }

    const templateFile = repo.envTemplates[0];
    const templateText = repo.readText(templateFile) || '';
    const required = parseEnvFileDetailed(templateText).entries;

    if (required.length === 0) {
      return {
        status: 'pass',
        message: `${templateFile} defines no environment variable keys`,
        evidence: [{ file: templateFile }],
      };
    }

    for (const req of required) {
      const envVal = repo.env[req.key];
      if (envVal !== undefined && envVal.trim().length > 0 && !localState.has(req.key)) {
        localState.set(req.key, {
          isEmpty: false,
          isPlaceholder: false,
          source: 'shell env',
        });
      }
    }

    /** @type {Array<{ key: string, line: number }>} */
    const missing = [];
    /** @type {Array<{ key: string, source: string }>} */
    const empty = [];
    /** @type {Array<{ key: string, source: string }>} */
    const placeholders = [];

    for (const req of required) {
      const state = localState.get(req.key);
      if (!state) {
        missing.push({ key: req.key, line: req.line });
      } else if (state.isEmpty && !req.isEmpty) {
        empty.push({ key: req.key, source: state.source });
      } else if (state.isPlaceholder) {
        placeholders.push({ key: req.key, source: state.source });
      }
    }

    if (repo.envFiles.length === 0 && missing.length > 0) {
      const copyCmd = repo.platform === 'win32'
        ? `copy ${templateFile} .env`
        : `cp ${templateFile} .env`;
      return {
        status: 'fail',
        message: `No .env file found (${missing.length} keys defined in ${templateFile}: ${summarizeKeys(missing.map((m) => m.key))})`,
        evidence: missing.slice(0, 10).map((m) => ({ file: templateFile, line: m.line, detail: `missing key ${m.key}` })),
        fix: `${copyCmd}  # then fill in the values`,
        explain:
          `The repository provides ${templateFile} with ${required.length} key(s), and none of the standard local env files (.env, .env.local, .env.development) exist.`,
        details: {
          templateFile,
          missingKeys: missing.map((m) => m.key),
          totalKeys: required.length,
          fixAction: { type: 'create-env-from-template', templateFile, targetFile: '.env' },
        },
      };
    }

    if (missing.length > 0) {
      return {
        status: 'fail',
        message: `Missing env keys from ${templateFile}: ${summarizeKeys(missing.map((m) => m.key))}`,
        evidence: missing.slice(0, 10).map((m) => ({ file: templateFile, line: m.line, detail: `missing key ${m.key}` })),
        fix: `Add ${missing.map((m) => m.key).join(', ')} to ${repo.envFiles[0] || '.env'}`,
        explain:
          `These keys exist in ${templateFile} but are not defined in ${repo.envFiles.join(', ')} or your shell environment. Secret values are never inspected for display.`,
        details: { templateFile, envFiles: repo.envFiles, missingKeys: missing.map((m) => m.key), placeholderKeys: placeholders.map((p) => p.key) },
      };
    }

    const issueKeys = [...empty, ...placeholders];
    if (issueKeys.length > 0 || formatHits.length > 0 || duplicateHits.length > 0) {
      const severity = config.placeholderSeverity ?? 'warn';
      const parts = [];
      if (placeholders.length > 0) parts.push(`placeholder values: ${summarizeKeys(placeholders.map((p) => p.key))}`);
      if (empty.length > 0) parts.push(`empty values: ${summarizeKeys(empty.map((e) => e.key))}`);
      if (formatHits.length > 0) parts.push(`format issues: ${formatHits.map((f) => `${f.key} (${f.issue})`).join(', ')}`);
      if (duplicateHits.length > 0) parts.push(`duplicates: ${duplicateHits.map((d) => d.key).join(', ')}`);

      return {
        status: severity,
        message: `All ${required.length} env keys present, but check ${parts.join('; ')}`,
        evidence: [
          ...issueKeys.slice(0, 8).map((k) => ({ file: k.source, detail: k.key })),
          ...formatHits.slice(0, 4).map((f) => ({ file: f.file, line: f.line, detail: `${f.key}: ${f.issue}` })),
          ...duplicateHits.slice(0, 4).map((d) => ({ file: d.file, line: d.line, detail: `duplicate ${d.key}` })),
        ],
        fix: `Review ${repo.envFiles[0] || '.env'} values`,
        explain:
          'Keys are defined, but one or more appear empty, malformed, duplicated, or still contain template placeholder text. Values are redacted for safety.',
        details: {
          templateFile,
          emptyKeys: empty.map((e) => e.key),
          placeholderKeys: placeholders.map((p) => p.key),
          formatIssues: formatHits.map((f) => ({ key: f.key, issue: f.issue })),
          duplicateKeys: duplicateHits.map((d) => d.key),
        },
      };
    }

    return {
      status: 'pass',
      message: `All ${required.length} env keys from ${templateFile} are set (${repo.envFiles.join(', ') || 'shell env'})`,
      evidence: [{ file: templateFile, detail: `${required.length} keys verified (values redacted)` }],
      details: { templateFile, envFiles: repo.envFiles, totalKeys: required.length },
    };
  },
};

/**
 * @param {string[]} keys
 */
function summarizeKeys(keys) {
  if (keys.length <= 5) return keys.join(', ');
  return `${keys.slice(0, 5).join(', ')} (+${keys.length - 5} more)`;
}
