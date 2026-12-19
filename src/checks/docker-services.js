/**
 * @typedef {{
 *   name: string,
 *   image?: string,
 *   ports: Array<{ host: number, container: number, raw: string, line: number }>,
 *   envFiles: string[],
 *   file: string,
 *   line: number,
 * }} ComposeService
 */

/**
 * Resolve simple `${VAR:-default}` or `${VAR-default}` expressions in port strings.
 * @param {string} raw
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
function interpolatePort(raw, env) {
  return raw.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-?([^}]*))?\}/g, (_m, varName, fallback) => {
    const fromEnv = env[varName];
    if (fromEnv && /^\d+$/.test(fromEnv.trim())) return fromEnv.trim();
    return fallback ?? '';
  });
}

/**
 * Parse a short docker-compose port mapping like "5432:5432", "127.0.0.1:5432:5432/tcp", "${DB_PORT:-5432}:5432".
 * @param {string} raw
 * @param {Record<string, string | undefined>} env
 * @returns {{ host: number, container: number } | null}
 */
function parseShortPort(raw, env) {
  const clean = interpolatePort(raw.replace(/['"]/g, '').trim(), env).replace(/\/(tcp|udp)$/i, '');
  const parts = clean.split(':');
  if (parts.length === 1) {
    const p = Number(parts[0]);
    return Number.isInteger(p) && p > 0 && p <= 65535 ? { host: p, container: p } : null;
  }
  const containerStr = parts[parts.length - 1];
  const hostStr = parts[parts.length - 2];
  if (!/^\d+$/.test(hostStr) || !/^\d+$/.test(containerStr)) return null;
  const host = Number(hostStr);
  const container = Number(containerStr);
  if (host <= 0 || host > 65535 || container <= 0 || container > 65535) return null;
  return { host, container };
}

/**
 * Lightweight, dependency-free parser for docker-compose services, images, ports, and env_file.
 * @param {string} text
 * @param {string} file
 * @param {Record<string, string | undefined>} [env]
 * @returns {ComposeService[]}
 */
export function parseComposeServices(text, file, env = {}) {
  /** @type {ComposeService[]} */
  const services = [];
  const lines = text.split(/\r?\n/);

  let inServices = false;
  let servicesIndent = -1;
  let serviceIndent = -1;
  /** @type {ComposeService | null} */
  let current = null;
  /** @type {'none' | 'ports' | 'env_file'} */
  let section = 'none';
  let sectionIndent = -1;
  /** @type {{ target?: number, published?: number, line?: number } | null} */
  let longPort = null;

  const flushLongPort = () => {
    if (longPort && current && longPort.published) {
      current.ports.push({
        host: longPort.published,
        container: longPort.target ?? longPort.published,
        raw: `${longPort.published}:${longPort.target ?? longPort.published}`,
        line: longPort.line ?? current.line,
      });
    }
    longPort = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    // Strip comments outside quotes (simple heuristic)
    const stripped = rawLine.replace(/^\s*#.*$/, '').replace(/\s+#[^'"]*$/, '');
    if (!stripped.trim()) continue;

    const indent = stripped.search(/\S/);
    const trimmed = stripped.trim();

    if (/^services\s*:\s*$/.test(trimmed)) {
      inServices = true;
      servicesIndent = indent;
      serviceIndent = -1;
      current = null;
      section = 'none';
      continue;
    }

    if (!inServices) continue;

    // Leaving services block
    if (indent <= servicesIndent && !trimmed.startsWith('-')) {
      flushLongPort();
      inServices = false;
      current = null;
      section = 'none';
      continue;
    }

    // Detect service name level
    if (serviceIndent === -1 && indent > servicesIndent) {
      serviceIndent = indent;
    }

    if (indent === serviceIndent && /^([A-Za-z0-9_.-]+)\s*:\s*$/.test(trimmed)) {
      flushLongPort();
      const name = trimmed.replace(/:\s*$/, '').trim();
      current = { name, ports: [], envFiles: [], file, line: i + 1 };
      services.push(current);
      section = 'none';
      continue;
    }

    if (!current) continue;

    // Inside a service definition
    if (section !== 'none' && indent <= sectionIndent && !trimmed.startsWith('-')) {
      flushLongPort();
      section = 'none';
    }

    if (section === 'none') {
      const imgMatch = /^image\s*:\s*(['"]?)([^'"]+)\1/.exec(trimmed);
      if (imgMatch) {
        current.image = imgMatch[2].trim();
        continue;
      }
      if (/^ports\s*:\s*$/.test(trimmed)) {
        section = 'ports';
        sectionIndent = indent;
        continue;
      }
      // Inline array: ports: ["5432:5432"]
      const inlinePorts = /^ports\s*:\s*\[([^\]]+)\]/.exec(trimmed);
      if (inlinePorts) {
        for (const item of inlinePorts[1].split(',')) {
          const parsed = parseShortPort(item, env);
          if (parsed) current.ports.push({ ...parsed, raw: item.trim(), line: i + 1 });
        }
        continue;
      }
      if (/^env_file\s*:\s*$/.test(trimmed)) {
        section = 'env_file';
        sectionIndent = indent;
        continue;
      }
      const singleEnv = /^env_file\s*:\s*(['"]?)([^'"]+)\1/.exec(trimmed);
      if (singleEnv) {
        current.envFiles.push(singleEnv[2].trim());
        continue;
      }
    } else if (section === 'ports') {
      if (trimmed.startsWith('-')) {
        flushLongPort();
        const item = trimmed.slice(1).trim();
        // Long port syntax: "- target: 5432"
        const targetMatch = /^target\s*:\s*(\d+)/.exec(item);
        const pubMatch = /^published\s*:\s*['"]?(.+?)['"]?$/.exec(item);
        if (targetMatch || pubMatch) {
          longPort = { line: i + 1 };
          if (targetMatch) longPort.target = Number(targetMatch[1]);
          if (pubMatch) {
            const val = interpolatePort(pubMatch[1], env);
            if (/^\d+$/.test(val)) longPort.published = Number(val);
          }
        } else {
          const parsed = parseShortPort(item, env);
          if (parsed) current.ports.push({ ...parsed, raw: item.replace(/['"]/g, ''), line: i + 1 });
        }
      } else if (longPort) {
        const targetMatch = /^target\s*:\s*(\d+)/.exec(trimmed);
        const pubMatch = /^published\s*:\s*['"]?(.+?)['"]?$/.exec(trimmed);
        if (targetMatch) longPort.target = Number(targetMatch[1]);
        if (pubMatch) {
          const val = interpolatePort(pubMatch[1], env);
          if (/^\d+$/.test(val)) longPort.published = Number(val);
        }
      }
    } else if (section === 'env_file') {
      if (trimmed.startsWith('-')) {
        const val = trimmed.slice(1).trim().replace(/^['"]|['"]$/g, '');
        if (val && !val.includes(':')) current.envFiles.push(val);
      }
    }
  }

  flushLongPort();
  return services;
}

/**
 * Collect all compose services across all detected compose files in the repo.
 * @param {import('../types.js').RepoContext} repo
 * @returns {ComposeService[]}
 */
export function getAllComposeServices(repo) {
  /** @type {ComposeService[]} */
  const all = [];
  for (const file of repo.composeFiles) {
    const text = repo.readText(file);
    if (text) all.push(...parseComposeServices(text, file, repo.env));
  }
  return all;
}

/** @type {import('../types.js').CheckPlugin} */
export const dockerServicesCheck = {
  id: 'docker-services',
  title: 'Docker & services',
  category: 'services',
  description: 'Detects docker-compose services and checks that Docker is installed and the daemon is running.',
  whatItChecks: [
    'Detects docker-compose.yml / compose.yml files and parses declared services, images, and ports.',
    'Runs allow-listed `docker --version` and `docker info` to verify Docker CLI and daemon availability.',
    'Checks whether Compose v2 (`docker compose`) or legacy `docker-compose` is available.',
  ],
  detect(repo) {
    return repo.composeFiles.length > 0;
  },
  async run(ctx) {
    const { repo, runner } = ctx;
    const services = getAllComposeServices(repo);
    const composeFile = repo.composeFiles[0];
    const svcSummary = services.length > 0
      ? services.map((s) => s.name).join(', ')
      : 'no services parsed';

    const evidence = repo.composeFiles.map((f) => ({
      file: f,
      detail: `${services.filter((s) => s.file === f).length} service(s)`,
    }));

    const dockerVer = await runner.run('docker', ['--version']);
    if (!dockerVer.ok) {
      const fix = repo.platform === 'darwin'
        ? 'brew install --cask docker'
        : repo.platform === 'win32'
          ? 'winget install Docker.DockerDesktop'
          : 'Install Docker Engine: https://docs.docker.com/engine/install/';
      return {
        status: 'fail',
        message: `Docker not found (${composeFile} declares: ${svcSummary})`,
        evidence,
        fix,
        explain:
          `This repository defines container services (${svcSummary}) in ${composeFile}, but Docker CLI is not installed or not on PATH.`,
        details: { services: services.map((s) => ({ name: s.name, image: s.image, ports: s.ports.map((p) => p.host) })) },
      };
    }

    const dockerInfo = await runner.run('docker', ['info'], { timeoutMs: 6000 });
    if (!dockerInfo.ok) {
      const fix = repo.platform === 'darwin'
        ? 'open -a Docker'
        : repo.platform === 'win32'
          ? 'Start Docker Desktop'
          : 'sudo systemctl start docker';
      return {
        status: 'fail',
        message: `Docker daemon is not running (${composeFile} declares: ${svcSummary})`,
        evidence,
        fix,
        explain:
          `Docker CLI is installed, but \`docker info\` failed — the Docker daemon appears to be stopped or inaccessible.`,
        details: { dockerVersion: dockerVer.stdout, services: services.map((s) => s.name) },
      };
    }

    // Check compose availability
    const composeV2 = await runner.run('docker', ['compose', 'version']);
    const composeV1 = !composeV2.ok ? await runner.run('docker-compose', ['--version']) : null;
    if (!composeV2.ok && (!composeV1 || !composeV1.ok)) {
      return {
        status: 'warn',
        message: `Docker is running, but Docker Compose plugin was not found (${svcSummary})`,
        evidence,
        fix: 'Install Docker Compose v2 plugin or update Docker Desktop',
      };
    }

    const serviceCount = services.length;
    return {
      status: 'pass',
      message: `Docker running (${serviceCount} service${serviceCount === 1 ? '' : 's'} in ${composeFile}: ${svcSummary})`,
      evidence,
      details: {
        dockerVersion: dockerVer.stdout,
        composeVersion: composeV2.ok ? composeV2.stdout : composeV1?.stdout,
        services: services.map((s) => ({ name: s.name, image: s.image, ports: s.ports.map((p) => p.host) })),
      },
    };
  },
};
