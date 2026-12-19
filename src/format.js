/**
 * ANSI color helper respecting NO_COLOR and TTY detection.
 * @param {boolean} useColor
 */
function makeColors(useColor) {
  const wrap = (/** @type {string} */ code) => (/** @type {string} */ text) =>
    useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  return {
    green: wrap('32'),
    yellow: wrap('33'),
    red: wrap('31'),
    cyan: wrap('36'),
    dim: wrap('2'),
    bold: wrap('1'),
  };
}

/**
 * @param {import('./types.js').CheckStatus} status
 * @param {ReturnType<typeof makeColors>} c
 */
function statusSymbol(status, c) {
  if (status === 'pass') return c.green('✔');
  if (status === 'warn') return c.yellow('⚠');
  if (status === 'fail') return c.red('✖');
  return c.dim('○');
}

/**
 * Format a DoctorReport for human-readable terminal output.
 * @param {import('./types.js').DoctorReport} report
 * @param {{ color?: boolean, verbose?: boolean, warnings?: string[] }} [options]
 * @returns {string}
 */
export function formatTerminal(report, options = {}) {
  const useColor = options.color ?? (Boolean(process.stdout.isTTY) && !process.env.NO_COLOR);
  const c = makeColors(useColor);
  const verbose = Boolean(options.verbose);
  const lines = [];

  lines.push(`${c.bold('whyrepo')} ${c.dim(`v${report.toolVersion}`)}  ${c.cyan(report.repo.name)}`);
  if (verbose) {
    lines.push(c.dim(`  Path: ${report.repo.path}  |  Platform: ${report.system.platform}/${report.system.arch}  |  Node: ${report.system.nodeVersion}`));
  }
  lines.push('');

  for (const w of options.warnings ?? []) {
    lines.push(`${c.yellow('⚠')} ${c.dim(w)}`);
  }
  if ((options.warnings ?? []).length > 0) lines.push('');

  if (report.results.length === 0) {
    lines.push(c.yellow('○') + ' No standard runtime, service, or env manifests found in this folder.');
    if (report.repo.topLevelSummary) {
      lines.push(`    ${c.dim(`saw: ${report.repo.topLevelSummary}`)}`);
    }
    if (report.repo.nestedProjects && report.repo.nestedProjects.length > 0) {
      lines.push('');
      lines.push(c.bold('  Found project(s) inside subdirectories:'));
      for (const np of report.repo.nestedProjects) {
        const displayPath = report.system.platform === 'win32'
          ? `.\\${np.relPath.replace(/\//g, '\\')}`
          : `./${np.relPath}`;
        lines.push(`    ${c.cyan(`whyrepo --cwd ${displayPath}`)}  ${c.dim(`(${np.markers.join(', ')})`)}`);
      }
    } else {
      lines.push('');
      lines.push(c.dim('  Looks like a docs, prompt/workflow, or non-standard repo (or a parent folder).'));
      lines.push(c.dim('  Checked for: package.json, .nvmrc, docker-compose.yml, .env.example, Makefile,'));
      lines.push(c.dim('               pyproject.toml, requirements.txt, go.mod, Cargo.toml, .git'));
      lines.push(c.dim('  Tip: Run `whyrepo --list` to see all checks, or `whyrepo init --js` to add custom checks.'));
    }
  }

  for (const r of report.results) {
    if (r.status === 'skip' && !verbose) continue;
    const sym = statusSymbol(r.status, c);
    const fixPart = r.fix ? `  ${c.dim('→')}  ${c.cyan(r.fix)}` : '';
    const durPart = verbose && r.durationMs !== undefined ? c.dim(` (${r.durationMs}ms)`) : '';
    lines.push(`${sym} ${r.message}${fixPart}${durPart}`);

    if (verbose || r.status === 'fail' || r.status === 'warn') {
      if (r.evidence.length > 0) {
        const evText = r.evidence
          .slice(0, verbose ? 10 : 3)
          .map((e) => `${e.file}${e.line ? `:${e.line}` : ''}${e.detail ? ` (${e.detail})` : ''}`)
          .join(', ');
        lines.push(`    ${c.dim(`evidence: ${evText}`)}`);
      }
      if (verbose && r.id) {
        lines.push(`    ${c.dim(`check: ${r.id}`)}`);
      }
    }
  }

  lines.push('');
  const parts = [];
  if (report.summary.pass > 0) parts.push(c.green(`${report.summary.pass} passed`));
  if (report.summary.warn > 0) parts.push(c.yellow(`${report.summary.warn} warning${report.summary.warn === 1 ? '' : 's'}`));
  if (report.summary.fail > 0) parts.push(c.red(`${report.summary.fail} failed`));
  if (report.summary.skip > 0 && verbose) parts.push(c.dim(`${report.summary.skip} had nothing to report`));

  lines.push(`${c.dim('Summary:')} ${parts.join(', ') || 'nothing checked'} ${c.dim(`in ${report.summary.durationMs}ms`)}`);
  if (report.summary.fail > 0 || report.summary.warn > 0) {
    lines.push(c.dim('Tip: Run `whyrepo explain <check>` for details, or `whyrepo report` for a shareable bug report.'));
  }

  return lines.join('\n') + '\n';
}

/**
 * Format a DoctorReport as JSON.
 * @param {import('./types.js').DoctorReport} report
 * @returns {string}
 */
export function formatJson(report) {
  return JSON.stringify(report, null, 2) + '\n';
}

/**
 * Format a redacted, shareable Markdown diagnostic report for GitHub issues / onboarding help.
 * Absolute user paths are omitted to avoid leaking usernames or directory layouts.
 * @param {import('./types.js').DoctorReport} report
 * @returns {string}
 */
export function formatMarkdownReport(report) {
  const icon = (/** @type {import('./types.js').CheckStatus} */ s) =>
    s === 'pass' ? 'PASS' : s === 'warn' ? 'WARN' : s === 'fail' ? 'FAIL' : 'SKIP';

  const lines = [
    `## whyrepo diagnostic report`,
    '',
    `- **Repo:** \`${report.repo.name}\``,
    `- **Platform:** \`${report.system.platform}/${report.system.arch}\``,
    `- **Node:** \`${report.system.nodeVersion}\``,
    `- **Lockfiles:** ${report.repo.lockfiles.length > 0 ? report.repo.lockfiles.map((f) => `\`${f}\``).join(', ') : 'none'}`,
    `- **Compose files:** ${report.repo.composeFiles.length > 0 ? report.repo.composeFiles.map((f) => `\`${f}\``).join(', ') : 'none'}`,
    `- **Workspaces:** ${report.repo.workspaces}`,
    `- **Generated:** ${report.generatedAt} (\`whyrepo v${report.toolVersion}\`)`,
    '',
    `| Status | Check | Message | Suggested Fix |`,
    `|---|---|---|---|`,
  ];

  for (const r of report.results) {
    if (r.status === 'skip') continue;
    const msg = r.message.replace(/\|/g, '\\|');
    const fix = r.fix ? `\`${r.fix.replace(/\|/g, '\\|')}\`` : '-';
    lines.push(`| ${icon(r.status)} | \`${r.id}\` | ${msg} | ${fix} |`);
  }

  lines.push('');
  lines.push(
    `_Summary: ${report.summary.pass} passed, ${report.summary.warn} warned, ${report.summary.fail} failed (${report.summary.durationMs}ms). Environment variable values are never included._`
  );
  return lines.join('\n') + '\n';
}

/**
 * Format detailed explanation for `whyrepo explain <check>`.
 * @param {import('./types.js').CheckPlugin} plugin
 * @param {import('./types.js').CheckResult[]} results
 * @param {{ color?: boolean }} [options]
 */
export function formatExplain(plugin, results, options = {}) {
  const useColor = options.color ?? (Boolean(process.stdout.isTTY) && !process.env.NO_COLOR);
  const c = makeColors(useColor);
  const lines = [
    `${c.bold(plugin.title)} ${c.dim(`(${plugin.id})`)}`,
    c.dim(`Category: ${plugin.category}`),
    '',
    plugin.description,
    '',
  ];

  if (plugin.whatItChecks && plugin.whatItChecks.length > 0) {
    lines.push(c.bold('What it checks:'));
    for (const bullet of plugin.whatItChecks) {
      lines.push(`  • ${bullet}`);
    }
    lines.push('');
  }

  if (results.length === 0) {
    lines.push(c.dim('Status in current repo: not applicable (did not detect relevant files).'));
  } else {
    lines.push(c.bold('Current repo findings:'));
    for (const r of results) {
      lines.push(`  ${statusSymbol(r.status, c)} ${r.message}`);
      if (r.explain) lines.push(`    ${r.explain}`);
      if (r.evidence.length > 0) {
        lines.push(`    ${c.dim('Evidence:')}`);
        for (const e of r.evidence) {
          lines.push(`      - ${e.file}${e.line ? `:${e.line}` : ''}${e.detail ? ` - ${e.detail}` : ''}`);
        }
      }
      if (r.fix) {
        lines.push(`    ${c.cyan(`Fix: ${r.fix}`)}`);
      }
      lines.push('');
    }
  }

  return lines.join('\n') + '\n';
}
