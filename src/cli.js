import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN_CHECKS } from './checks/index.js';
import { STARTER_JS_CONFIG, STARTER_JSON_CONFIG } from './config.js';
import { findCheckById, runDoctor, TOOL_VERSION } from './engine.js';
import { executeSafeFixes, planSafeFixes } from './fix.js';
import { formatExplain, formatJson, formatMarkdownReport, formatTerminal } from './format.js';

const HELP_TEXT = `
whyrepo v${TOOL_VERSION} — Diagnose why a repo won't run on your machine

Usage:
  whyrepo [options]                Check current repo and print pass/warn/fail list
  whyrepo fix [--dry-run] [--yes]  Interactively apply safe allow-listed fixes
  whyrepo explain <check>          Explain what a check inspects and why it failed
  whyrepo report                   Output a redacted Markdown report for GitHub issues
  whyrepo init [--js]              Create a starter whyrepo.config.json (or .mjs)

Options:
  --json                 Machine-readable JSON output
  --ci                   Exit with non-zero code on failure (1)
  --strict               With --ci, also exit non-zero on warnings
  --dry-run              With fix, preview safe fixes without running them
  --yes, -y              With fix, apply safe fixes without prompting
  --cwd <path>           Run against a different directory
  --only <checks>        Comma-separated check IDs or categories to run
  --skip <checks>        Comma-separated check IDs or categories to skip
  --trust-config         Allow executing whyrepo.config.{mjs,js,cjs} custom checks
  --verbose, -v          Show evidence, timings, check IDs, and skipped checks
  --list                 List all built-in checks
  --no-color             Disable ANSI color output
  --version, -V          Print version
  --help, -h             Show this help

Examples:
  whyrepo
  whyrepo --json
  whyrepo --ci --strict
  whyrepo explain env-vars
  whyrepo --cwd ../other-project --verbose
  whyrepo report > whyrepo-report.md
`.trim() + '\n';

/**
 * Parse CLI arguments without external dependencies.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  /** @type {{
   *   command: 'check' | 'explain' | 'report' | 'init' | 'fix',
   *   positional: string[],
   *   json: boolean,
   *   ci: boolean,
   *   strict: boolean,
   *   verbose: boolean,
   *   list: boolean,
   *   help: boolean,
   *   version: boolean,
   *   noColor: boolean,
   *   trustConfig: boolean,
   *   js: boolean,
   *   dryRun: boolean,
   *   yes: boolean,
   *   cwd?: string,
   *   only?: string[],
   *   skip?: string[],
   *   error?: string,
   * }} */
  const parsed = {
    command: 'check',
    positional: [],
    json: false,
    ci: false,
    strict: false,
    verbose: false,
    list: false,
    help: false,
    version: false,
    noColor: false,
    trustConfig: false,
    js: false,
    dryRun: false,
    yes: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') parsed.json = true;
    else if (arg === '--ci') parsed.ci = true;
    else if (arg === '--strict') parsed.strict = true;
    else if (arg === '--verbose' || arg === '-v') parsed.verbose = true;
    else if (arg === '--list') parsed.list = true;
    else if (arg === '--help' || arg === '-h') parsed.help = true;
    else if (arg === '--version' || arg === '-V') parsed.version = true;
    else if (arg === '--no-color') parsed.noColor = true;
    else if (arg === '--trust-config') parsed.trustConfig = true;
    else if (arg === '--js') parsed.js = true;
    else if (arg === '--dry-run') parsed.dryRun = true;
    else if (arg === '--yes' || arg === '-y') parsed.yes = true;
    else if (arg === '--cwd') {
      const next = argv[++i];
      if (!next) return { ...parsed, error: '--cwd requires a directory path' };
      parsed.cwd = next;
    } else if (arg.startsWith('--cwd=')) {
      parsed.cwd = arg.slice('--cwd='.length);
    } else if (arg === '--only') {
      const next = argv[++i];
      if (!next) return { ...parsed, error: '--only requires a comma-separated list' };
      parsed.only = next.split(',');
    } else if (arg.startsWith('--only=')) {
      parsed.only = arg.slice('--only='.length).split(',');
    } else if (arg === '--skip') {
      const next = argv[++i];
      if (!next) return { ...parsed, error: '--skip requires a comma-separated list' };
      parsed.skip = next.split(',');
    } else if (arg.startsWith('--skip=')) {
      parsed.skip = arg.slice('--skip='.length).split(',');
    } else if (arg.startsWith('-')) {
      return { ...parsed, error: `Unknown flag: ${arg}` };
    } else {
      parsed.positional.push(arg);
    }
  }

  const first = parsed.positional[0];
  if (first === 'explain' || first === 'report' || first === 'init' || first === 'fix') {
    parsed.command = first;
    parsed.positional = parsed.positional.slice(1);
  } else if (first === 'check') {
    parsed.command = 'check';
    parsed.positional = parsed.positional.slice(1);
  }

  return parsed;
}

/**
 * Main CLI runner. Returns process exit code.
 * @param {string[]} argv
 * @param {{ stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream, cwd?: string }} [io]
 * @returns {Promise<number>}
 */
export async function main(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const args = parseArgs(argv);

  if (args.error) {
    stderr.write(`Error: ${args.error}\nRun \`whyrepo --help\` for usage.\n`);
    return 2;
  }

  if (args.help) {
    stdout.write(HELP_TEXT);
    return 0;
  }

  if (args.version) {
    stdout.write(`${TOOL_VERSION}\n`);
    return 0;
  }

  const useColor = args.noColor ? false : (Boolean(/** @type {any} */ (stdout).isTTY) && !process.env.NO_COLOR);

  if (args.list) {
    if (args.json) {
      stdout.write(JSON.stringify(BUILTIN_CHECKS.map((c) => ({ id: c.id, title: c.title, category: c.category, description: c.description })), null, 2) + '\n');
    } else {
      stdout.write('Available checks:\n\n');
      for (const c of BUILTIN_CHECKS) {
        stdout.write(`  ${c.id.padEnd(22)} ${c.category.padEnd(12)} ${c.description}\n`);
      }
      stdout.write('\n');
    }
    return 0;
  }

  const targetCwd = path.resolve(args.cwd ?? io.cwd ?? process.cwd());

  if (args.command === 'init') {
    const filename = args.js ? 'whyrepo.config.mjs' : 'whyrepo.config.json';
    const fullPath = path.join(targetCwd, filename);
    if (fs.existsSync(fullPath)) {
      stderr.write(`${filename} already exists in ${targetCwd}\n`);
      return 1;
    }
    fs.writeFileSync(fullPath, args.js ? STARTER_JS_CONFIG : STARTER_JSON_CONFIG, 'utf8');
    stdout.write(`Created ${filename}\n`);
    if (args.js) {
      stdout.write(`Note: Run with \`whyrepo --trust-config\` to execute custom JS checks.\n`);
    }
    return 0;
  }

  if (args.command === 'explain') {
    const checkId = args.positional[0];
    if (!checkId) {
      stderr.write('Usage: whyrepo explain <check-id>\nRun `whyrepo --list` to see all check IDs.\n');
      return 2;
    }
    const plugin = findCheckById(checkId);
    if (!plugin) {
      stderr.write(`Unknown check: "${checkId}". Run \`whyrepo --list\` to see available checks.\n`);
      return 1;
    }
    const { report } = await runDoctor({
      cwd: targetCwd,
      only: [plugin.id],
      trustConfig: args.trustConfig,
    });
    const matching = report.results.filter((r) => r.id === plugin.id || r.id.startsWith(`${plugin.id}:`));
    if (args.json) {
      stdout.write(JSON.stringify({ check: { id: plugin.id, title: plugin.title, category: plugin.category, description: plugin.description, whatItChecks: plugin.whatItChecks }, results: matching }, null, 2) + '\n');
    } else {
      stdout.write(formatExplain(plugin, matching, { color: useColor }));
    }
    return 0;
  }

  if (!fs.existsSync(targetCwd)) {
    stderr.write(`Directory does not exist: ${targetCwd}\n`);
    return 2;
  }

  const { report, warnings } = await runDoctor({
    cwd: targetCwd,
    only: args.only,
    skip: args.skip,
    trustConfig: args.trustConfig,
  });

  if (args.command === 'fix') {
    const actions = planSafeFixes(report);
    const fixSummary = await executeSafeFixes(actions, {
      dryRun: args.dryRun,
      yes: args.yes,
      stdout,
    });
    if (!args.dryRun && fixSummary.applied > 0) {
      stdout.write('\nRe-checking repository...\n\n');
      const { report: after, warnings: afterWarnings } = await runDoctor({
        cwd: targetCwd,
        only: args.only,
        skip: args.skip,
        trustConfig: args.trustConfig,
      });
      stdout.write(formatTerminal(after, { color: useColor, verbose: args.verbose, warnings: afterWarnings }));
      return after.summary.fail > 0 ? 1 : 0;
    }
    return fixSummary.failed > 0 ? 1 : 0;
  }

  if (args.command === 'report') {
    stdout.write(formatMarkdownReport(report));
  } else if (args.json) {
    stdout.write(formatJson(report));
  } else {
    stdout.write(formatTerminal(report, { color: useColor, verbose: args.verbose, warnings }));
  }

  if (args.ci) {
    if (report.summary.fail > 0) return 1;
    if (args.strict && report.summary.warn > 0) return 1;
  }
  return 0;
}
