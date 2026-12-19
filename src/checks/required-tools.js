import path from 'node:path';

/** Shell builtins and wrappers that should never be reported as missing tools on PATH. */
const SHELL_BUILTINS = new Set([
  'echo', 'cd', 'pwd', 'export', 'set', 'unset', 'env', 'source', 'true', 'false',
  'test', 'exit', 'printf', 'read', 'shift', 'exec', 'eval', 'trap', 'wait', 'umask',
  'alias', 'if', 'then', 'else', 'elif', 'fi', 'for', 'do', 'done', 'while', 'case',
  'esac', 'return', 'command', 'type', 'which', 'sh', 'bash', 'zsh', 'cmd', 'call',
  'copy', 'xcopy', 'del', 'dir', 'move', 'ren', 'mkdir', 'md', 'rmdir', 'rd', 'cls',
  'rm', 'cp', 'mv', 'ls', 'cat', 'touch', 'chmod', 'chown', 'ln', 'find', 'xargs',
  'grep', 'sed', 'awk', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'tee',
  'sleep', 'date', 'kill', 'nohup', 'time', 'timeout', 'x', 'rem', 'goto', 'start',
  'npx', 'pnpx', 'bunx', 'npm', 'pnpm', 'yarn', 'bun', 'node', 'cross-env',
  'run-p', 'run-s', 'concurrently', 'dotenv', 'nodemon', 'rimraf', 'shx', 'cpy',
]);

/** Package manager / JS script wrappers where we look past flags (or after `--`) for the inner command. */
const SKIP_NEXT_WRAPPERS = new Set(['cross-env', 'env', 'sudo', 'npx', 'pnpx', 'bunx', 'dotenv', 'dotenvx']);

/** Platform install hints for well-known developer CLI tools. @type {Record<string, Partial<Record<import('../types.js').Platform, string>>>} */
const TOOL_INSTALL_HINTS = {
  git: { darwin: 'brew install git', win32: 'winget install Git.Git', linux: 'sudo apt install git' },
  docker: { darwin: 'brew install --cask docker', win32: 'winget install Docker.DockerDesktop', linux: 'https://docs.docker.com/engine/install/' },
  make: { darwin: 'xcode-select --install', win32: 'winget install GnuWin32.Make', linux: 'sudo apt install build-essential' },
  python: { darwin: 'brew install python', win32: 'winget install Python.Python.3.12', linux: 'sudo apt install python3' },
  python3: { darwin: 'brew install python', win32: 'winget install Python.Python.3.12', linux: 'sudo apt install python3' },
  go: { darwin: 'brew install go', win32: 'winget install GoLang.Go', linux: 'sudo apt install golang-go' },
  cargo: { darwin: 'brew install rust', win32: 'winget install Rustlang.Rustup', linux: 'curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh' },
  rustc: { darwin: 'brew install rust', win32: 'winget install Rustlang.Rustup', linux: 'curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh' },
  jq: { darwin: 'brew install jq', win32: 'winget install jqlang.jq', linux: 'sudo apt install jq' },
  curl: { darwin: 'brew install curl', win32: 'Built into Windows 10+', linux: 'sudo apt install curl' },
  psql: { darwin: 'brew install libpq', win32: 'winget install PostgreSQL.PostgreSQL', linux: 'sudo apt install postgresql-client' },
  redis: { darwin: 'brew install redis', win32: 'Use Docker or WSL', linux: 'sudo apt install redis-tools' },
  'redis-cli': { darwin: 'brew install redis', win32: 'Use Docker or WSL', linux: 'sudo apt install redis-tools' },
  terraform: { darwin: 'brew install terraform', win32: 'winget install Hashicorp.Terraform', linux: 'https://developer.hashicorp.com/terraform/install' },
  ffmpeg: { darwin: 'brew install ffmpeg', win32: 'winget install Gyan.FFmpeg', linux: 'sudo apt install ffmpeg' },
  gh: { darwin: 'brew install gh', win32: 'winget install GitHub.cli', linux: 'sudo apt install gh' },
  just: { darwin: 'brew install just', win32: 'winget install Casey.Just', linux: 'cargo install just' },
  aws: { darwin: 'brew install awscli', win32: 'winget install Amazon.AWSCLI', linux: 'https://aws.amazon.com/cli/' },
  gcloud: { darwin: 'brew install --cask google-cloud-sdk', win32: 'winget install Google.CloudSDK', linux: 'https://cloud.google.com/sdk/docs/install' },
  kubectl: { darwin: 'brew install kubectl', win32: 'winget install Kubernetes.kubectl', linux: 'https://kubernetes.io/docs/tasks/tools/' },
  stripe: { darwin: 'brew install stripe/stripe-cli/stripe', win32: 'scoop install stripe', linux: 'https://stripe.com/docs/stripe-cli' },
  supabase: { darwin: 'brew install supabase/tap/supabase', win32: 'scoop install supabase', linux: 'https://supabase.com/docs/guides/cli' },
};

/**
 * Extract the leading executable name from a single shell command snippet.
 * Skips env variable assignments (FOO=bar) and known wrappers (cross-env, sudo, etc.).
 * @param {string} rawSegment
 * @returns {string | null}
 */
export function extractLeadingCommand(rawSegment) {
  let seg = rawSegment.trim();
  if (!seg || seg.startsWith('#') || seg.startsWith('@echo') || seg.startsWith('//')) return null;
  // Strip Makefile prefixes (@, -, +)
  seg = seg.replace(/^[@\-+]+/, '').trim();
  // Strip subshell parens
  seg = seg.replace(/^\(\s*/, '').trim();

  const tokens = seg.split(/\s+/);
  let waitingForDoubleDash = false;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i].replace(/^['"]|['"]$/g, '');
    if (!tok) continue;
    if (waitingForDoubleDash) {
      if (tok === '--') {
        waitingForDoubleDash = false;
      }
      continue;
    }
    // Skip shell env assignments: FOO=bar
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) continue;
    // Skip flags
    if (tok.startsWith('-')) continue;
    // Skip wrappers that invoke another command/package
    const lowerTok = tok.toLowerCase();
    if (SKIP_NEXT_WRAPPERS.has(lowerTok)) {
      if (lowerTok === 'npx' || lowerTok === 'pnpx' || lowerTok === 'bunx') return null;
      if (lowerTok === 'dotenv' || lowerTok === 'dotenvx') {
        waitingForDoubleDash = true;
      }
      continue;
    }
    // Skip relative paths, absolute paths, variables, or URLs
    if (tok.includes('/') || tok.includes('\\') || tok.startsWith('$') || tok.startsWith('%') || tok.startsWith('(') || tok.includes('://')) {
      return null;
    }
    // Must look like a simple binary name
    if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(tok)) return null;
    return tok;
  }
  return null;
}

/**
 * Split a script string on top-level command separators (&&, ||, ;, |).
 * @param {string} script
 * @returns {string[]}
 */
function splitScriptSegments(script) {
  return script.split(/\s*(?:&&|\|\||;|\|)\s*/);
}

/**
 * Extract tool references from package.json scripts.
 * @param {import('../types.js').RepoContext} repo
 * @returns {Map<string, Array<{ file: string, line?: number, detail: string }>>}
 */
function scanPackageJsonScripts(repo) {
  /** @type {Map<string, Array<{ file: string, line?: number, detail: string }>>} */
  const refs = new Map();
  const scripts = /** @type {Record<string, unknown> | undefined} */ (repo.packageJson?.scripts);
  if (!scripts || typeof scripts !== 'object') return refs;

  // Gather local bin names from root + workspace dependencies so we don't flag repo-local JS CLI tools
  const localDeps = new Set([
    ...Object.keys(/** @type {Record<string, unknown>} */ (repo.packageJson?.dependencies || {})),
    ...Object.keys(/** @type {Record<string, unknown>} */ (repo.packageJson?.devDependencies || {})),
    ...Object.keys(/** @type {Record<string, unknown>} */ (repo.packageJson?.optionalDependencies || {})),
  ]);
  for (const ws of repo.workspaces) {
    for (const k of Object.keys(/** @type {Record<string, unknown>} */ (ws.packageJson?.dependencies || {}))) localDeps.add(k);
    for (const k of Object.keys(/** @type {Record<string, unknown>} */ (ws.packageJson?.devDependencies || {}))) localDeps.add(k);
  }

  for (const [scriptName, cmd] of Object.entries(scripts)) {
    if (typeof cmd !== 'string') continue;
    for (const segment of splitScriptSegments(cmd)) {
      const tool = extractLeadingCommand(segment);
      if (!tool) continue;
      const lower = tool.toLowerCase();
      if (SHELL_BUILTINS.has(lower)) continue;
      // Ignore if binary lives in local node_modules/.bin
      if (
        repo.exists(path.join('node_modules', '.bin', tool)) ||
        repo.exists(path.join('node_modules', '.bin', `${tool}.cmd`))
      ) {
        continue;
      }
      // If node_modules isn't installed yet, still avoid noisy JS dev tool false positives when clearly in devDependencies
      if (!repo.exists('node_modules') && isLikelyLocalJsBin(tool, localDeps)) {
        continue;
      }
      const line = repo.findLine('package.json', `"${scriptName}"`);
      const list = refs.get(tool) ?? [];
      list.push({ file: 'package.json', line, detail: `script "${scriptName}"` });
      refs.set(tool, list);
    }
  }
  return refs;
}

/**
 * Heuristic to avoid flagging JS CLIs (like tsc, vite, vitest, eslint, tsx, next, astro) when node_modules isn't installed yet.
 * @param {string} tool
 * @param {Set<string>} deps
 */
function isLikelyLocalJsBin(tool, deps) {
  const lower = tool.toLowerCase();
  if (deps.has(lower) || deps.has(tool)) return true;

  // Scoped npm packages commonly expose a CLI named after the scope or package:
  // e.g. @biomejs/biome -> biome, @manypkg/cli -> manypkg, @svgr/cli -> svgr, @changesets/cli -> changeset
  for (const dep of deps) {
    const depLower = dep.toLowerCase();
    if (
      depLower.endsWith(`/${lower}`) ||
      depLower === `@${lower}/cli` ||
      depLower === `@${lower}s/cli` ||
      depLower.startsWith(`@${lower}/`)
    ) {
      return true;
    }
  }

  const knownAliases = {
    tsc: 'typescript',
    tsserver: 'typescript',
    prisma: 'prisma',
    drizzle: 'drizzle-kit',
    'drizzle-kit': 'drizzle-kit',
    storybook: '@storybook/react',
    playwright: '@playwright/test',
    turbo: 'turbo',
    nx: 'nx',
    wrangler: 'wrangler',
  };
  const alias = /** @type {Record<string, string>} */ (knownAliases)[lower];
  if (alias && deps.has(alias)) return true;
  return false;
}

/**
 * Extract tool references from Makefile recipe lines.
 * @param {import('../types.js').RepoContext} repo
 * @param {string} file
 * @returns {Map<string, Array<{ file: string, line?: number, detail: string }>>}
 */
function scanMakefile(repo, file) {
  /** @type {Map<string, Array<{ file: string, line?: number, detail: string }>>} */
  const refs = new Map();
  const text = repo.readText(file);
  if (!text) return refs;

  const lines = text.split(/\r?\n/);
  let currentTarget = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const targetMatch = /^([A-Za-z0-9_.-]+)\s*:(?!=)/.exec(line);
    if (targetMatch && !targetMatch[1].startsWith('.')) {
      currentTarget = targetMatch[1];
      continue;
    }
    if (line.startsWith('\t') && currentTarget) {
      for (const segment of splitScriptSegments(line.trim())) {
        const tool = extractLeadingCommand(segment);
        if (!tool || SHELL_BUILTINS.has(tool.toLowerCase())) continue;
        // Skip make recursive variable references
        const list = refs.get(tool) ?? [];
        list.push({ file, line: i + 1, detail: `target "${currentTarget}"` });
        refs.set(tool, list);
      }
    }
  }
  return refs;
}

/** @type {import('../types.js').CheckPlugin} */
export const requiredToolsCheck = {
  id: 'required-tools',
  title: 'Required CLI tools',
  category: 'tools',
  description: 'Inspects package.json scripts and Makefile targets and verifies referenced system tools exist on PATH (without running them).',
  whatItChecks: [
    'Parses the leading command in package.json scripts and Makefile targets.',
    'Filters out shell builtins, env assignments, npx/pnpx/bunx, and local node_modules/.bin binaries.',
    'Checks PATH via safe filesystem traversal — never executes repo scripts or unknown binaries.',
    'Supports ignoring noisy heuristic hits via whyrepo.config (e.g. `ignore: ["required-tools:jq"]`).',
  ],
  detect(repo) {
    return Boolean(
      repo.packageJson?.scripts ||
      repo.exists('Makefile') ||
      repo.exists('makefile')
    );
  },
  async run(ctx) {
    const { repo, runner, config } = ctx;
    /** @type {Map<string, Array<{ file: string, line?: number, detail: string }>>} */
    const allRefs = new Map();

    const merge = (/** @type {Map<string, Array<{ file: string, line?: number, detail: string }>>} */ src) => {
      for (const [tool, list] of src.entries()) {
        const existing = allRefs.get(tool) ?? [];
        existing.push(...list);
        allRefs.set(tool, existing);
      }
    };

    merge(scanPackageJsonScripts(repo));
    if (repo.exists('Makefile')) merge(scanMakefile(repo, 'Makefile'));
    else if (repo.exists('makefile')) merge(scanMakefile(repo, 'makefile'));

    const ignoreSet = new Set((config.ignore ?? []).map((x) => x.toLowerCase()));

    /** @type {Array<{ tool: string, refs: Array<{ file: string, line?: number, detail: string }> }>} */
    const missing = [];
    const found = [];

    for (const [tool, refs] of allRefs.entries()) {
      if (ignoreSet.has(`required-tools:${tool.toLowerCase()}`)) continue;
      const loc = runner.findOnPath(tool);
      if (loc) found.push(tool);
      else missing.push({ tool, refs });
    }

    if (allRefs.size === 0) {
      return {
        status: 'skip',
        message: 'No external CLI tools inferred from scripts or Makefile',
        evidence: [],
      };
    }

    if (missing.length === 0) {
      return {
        status: 'pass',
        message: `All ${found.length} inferred tool${found.length === 1 ? '' : 's'} found on PATH (${found.slice(0, 6).join(', ')}${found.length > 6 ? ', ...' : ''})`,
        evidence: found.slice(0, 6).map((t) => ({ file: allRefs.get(t)?.[0].file || 'package.json', detail: t })),
        details: { found },
      };
    }

    return missing.map((item) => {
      const firstRef = item.refs[0];
      const hint = TOOL_INSTALL_HINTS[item.tool.toLowerCase()]?.[repo.platform];
      return {
        id: `required-tools:${item.tool}`,
        title: `Tool: ${item.tool}`,
        category: 'tools',
        status: 'warn',
        message: `"${item.tool}" not found on PATH (used in ${firstRef.file}${firstRef.line ? `:${firstRef.line}` : ''} ${firstRef.detail})`,
        evidence: item.refs.slice(0, 5),
        fix: hint || `Install "${item.tool}" and ensure it is on your PATH (or silence via ignore: ["required-tools:${item.tool}"])`,
        explain:
          `Script inference detected "${item.tool}" as a leading command in ${item.refs.map((r) => `${r.file} (${r.detail})`).join(', ')}. Because inferring tools from scripts is heuristic, this is reported as a warning.`,
        details: { tool: item.tool, references: item.refs },
      };
    });
  },
};
