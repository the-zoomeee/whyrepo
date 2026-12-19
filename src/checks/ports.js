import { parseDevcontainer } from './ci-drift.js';
import { getAllComposeServices } from './docker-services.js';

/**
 * Infer likely dev server ports from package.json scripts (conservative heuristic).
 * @param {import('../types.js').RepoContext} repo
 * @returns {Array<{ port: number, label: string, file: string, line?: number }>}
 */
function inferPortsFromScripts(repo) {
  /** @type {Array<{ port: number, label: string, file: string, line?: number }>} */
  const found = [];
  const scripts = /** @type {Record<string, unknown> | undefined} */ (repo.packageJson?.scripts);
  if (!scripts || typeof scripts !== 'object') return found;

  const seen = new Set();
  for (const [name, cmd] of Object.entries(scripts)) {
    if (typeof cmd !== 'string') continue;
    // Only inspect dev/start/serve scripts to avoid false positives
    if (!/^(dev|start|serve|preview)\b/i.test(name)) continue;

    const patterns = [
      /(?:--port|-p)\s*[=\s]\s*(\d{2,5})\b/g,
      /\bPORT=(\d{2,5})\b/g,
    ];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(cmd)) !== null) {
        const port = Number(m[1]);
        if (port >= 80 && port <= 65535 && !seen.has(port)) {
          seen.add(port);
          found.push({
            port,
            label: `script "${name}"`,
            file: 'package.json',
            line: repo.findLine('package.json', `"${name}"`),
          });
        }
      }
    }
  }
  return found;
}

/**
 * Collect all ports to check (compose services + config overrides + inferred script ports).
 * @param {import('../types.js').RepoContext} repo
 * @param {import('../types.js').WhyRepoConfig} config
 * @returns {Array<{ port: number, label: string, file: string, line?: number, source: 'compose' | 'config' | 'script' }>}
 */
export function collectExpectedPorts(repo, config) {
  /** @type {Array<{ port: number, label: string, file: string, line?: number, source: 'compose' | 'config' | 'script' }>} */
  const targets = [];
  const seen = new Set();

  for (const svc of getAllComposeServices(repo)) {
    for (const p of svc.ports) {
      if (seen.has(p.host)) continue;
      seen.add(p.host);
      const hint = svc.image ? `${svc.name} (${svc.image})` : svc.name;
      targets.push({
        port: p.host,
        label: `docker-compose expects ${hint}`,
        file: svc.file,
        line: p.line,
        source: 'compose',
      });
    }
  }

  for (const entry of config.ports ?? []) {
    const port = typeof entry === 'number' ? entry : entry.port;
    const label = typeof entry === 'number' ? 'configured in whyrepo config' : (entry.label || 'configured in whyrepo config');
    if (Number.isInteger(port) && port > 0 && port <= 65535 && !seen.has(port)) {
      seen.add(port);
      targets.push({ port, label, file: 'whyrepo.config', source: 'config' });
    }
  }

  for (const sp of inferPortsFromScripts(repo)) {
    if (!seen.has(sp.port)) {
      seen.add(sp.port);
      targets.push({ ...sp, source: 'script' });
    }
  }

  for (const dcFile of ['.devcontainer/devcontainer.json', 'devcontainer.json']) {
    const text = repo.readText(dcFile);
    if (!text) continue;
    const dc = parseDevcontainer(text);
    for (const p of dc?.forwardPorts ?? []) {
      if (!seen.has(p)) {
        seen.add(p);
        targets.push({ port: p, label: `devcontainer forwardPorts`, file: dcFile, source: 'config' });
      }
    }
  }

  return targets;
}

/** @type {import('../types.js').CheckPlugin} */
export const portsCheck = {
  id: 'ports',
  title: 'Port availability',
  category: 'services',
  description: 'Checks whether ports declared in docker-compose, whyrepo config, or dev scripts are already in use.',
  whatItChecks: [
    'Collects host ports mapped in docker-compose files, extra ports in whyrepo.config, and explicit dev/start script ports.',
    'Attempts a brief loopback TCP bind on IPv4/IPv6 to detect if a port is occupied.',
    'Reports the owning process and PID where OS permissions allow (netstat/tasklist on Windows, lsof/ss on macOS/Linux).',
  ],
  detect(repo) {
    return (
      repo.composeFiles.length > 0 ||
      Boolean(repo.packageJson?.scripts) ||
      repo.exists('.devcontainer/devcontainer.json') ||
      repo.exists('devcontainer.json')
    );
  },
  async run(ctx) {
    const targets = collectExpectedPorts(ctx.repo, ctx.config);
    if (targets.length === 0) {
      return {
        status: 'skip',
        message: 'No exposed ports declared in compose files or dev scripts',
        evidence: [],
      };
    }

    /** @type {import('../types.js').CheckResult[]} */
    const results = [];
    for (const t of targets) {
      const probe = await ctx.runner.checkPort(t.port);
      const evidence = [{ file: t.file, line: t.line, detail: `port ${t.port}` }];
      if (probe.inUse) {
        const ownerText = probe.owner ? ` by ${probe.owner}` : '';
        const fix = ctx.repo.platform === 'win32'
          ? `netstat -ano | findstr :${t.port}  # inspect PID, then stop it or change port`
          : `lsof -i :${t.port}  # inspect owning process, or stop existing service`;
        results.push({
          id: `ports:${t.port}`,
          title: `Port ${t.port}`,
          category: 'services',
          status: 'warn',
          message: `Port ${t.port} is in use${ownerText} (${t.label})`,
          evidence,
          fix,
          explain:
            `Local TCP port ${t.port} is already bound${ownerText}. If the expected service is already running, you may be fine — otherwise this will cause EADDRINUSE.`,
          details: { port: t.port, inUse: true, owner: probe.owner, source: t.source },
        });
      } else {
        results.push({
          id: `ports:${t.port}`,
          title: `Port ${t.port}`,
          category: 'services',
          status: 'pass',
          message: `Port ${t.port} is free (${t.label})`,
          evidence,
          details: { port: t.port, inUse: false, source: t.source },
        });
      }
    }

    // If all ports are free, collapse into one crisp passing line
    if (results.every((r) => r.status === 'pass')) {
      return {
        status: 'pass',
        message: `All ${targets.length} declared port${targets.length === 1 ? '' : 's'} free (${targets.map((t) => t.port).join(', ')})`,
        evidence: targets.map((t) => ({ file: t.file, line: t.line, detail: `port ${t.port}` })),
        details: { ports: targets.map((t) => t.port) },
      };
    }

    return results;
  },
};
