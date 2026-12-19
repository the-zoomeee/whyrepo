/** @type {Record<string, number>} */
const DEFAULT_PROTOCOL_PORTS = {
  'postgres:': 5432,
  'postgresql:': 5432,
  'redis:': 6379,
  'rediss:': 6379,
  'mysql:': 3306,
  'mysql2:': 3306,
  'mariadb:': 3306,
  'mongodb:': 27017,
  'amqp:': 5672,
  'amqps:': 5671,
  'nats:': 4222,
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

/**
 * Extract local service port targets from .env files strictly in memory.
 * NEVER returns credentials, paths, query strings, or full URLs.
 * @param {import('../types.js').RepoContext} repo
 * @returns {Array<{ key: string, service: string, port: number, file: string, line: number }>}
 */
export function extractLocalServiceTargets(repo) {
  /** @type {Map<string, { key: string, service: string, port: number, file: string, line: number }>} */
  const targets = new Map();

  for (const file of repo.envFiles) {
    const text = repo.readText(file);
    if (!text) continue;
    const lines = text.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].trim();
      if (!raw || raw.startsWith('#')) continue;
      const withoutExport = raw.replace(/^export\s+/, '');
      const eqIdx = withoutExport.indexOf('=');
      if (eqIdx <= 0) continue;

      const key = withoutExport.slice(0, eqIdx).trim();
      if (!/(URL|URI|HOST|DSN)$/i.test(key)) continue;

      let val = withoutExport.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1).trim();
      }

      try {
        const parsed = new URL(val);
        const defaultPort = DEFAULT_PROTOCOL_PORTS[parsed.protocol.toLowerCase()];
        if (!defaultPort) continue;
        const host = parsed.hostname.toLowerCase();
        if (!LOCAL_HOSTS.has(host)) continue;

        const port = parsed.port ? Number(parsed.port) : defaultPort;
        if (!Number.isInteger(port) || port < 1 || port > 65535) continue;

        const service = parsed.protocol.replace(/:$/, '');
        targets.set(`${key}:${port}`, { key, service, port, file, line: i + 1 });
      } catch {
        // ignore unparseable URLs here (env-vars check handles format errors)
      }
    }
  }

  return [...targets.values()];
}

/** @type {import('../types.js').CheckPlugin} */
export const localServicesCheck = {
  id: 'local-services',
  title: 'Local DB & cache services',
  category: 'services',
  description: 'Checks whether local databases/caches referenced in .env* (Postgres, Redis, MySQL, Mongo, RabbitMQ) are actually listening.',
  whatItChecks: [
    'Reads local .env* URLs strictly in memory (credentials and full URLs are never stored or printed).',
    'When a service URL points to localhost/127.0.0.1, probes whether anything is listening on that port.',
  ],
  detect(repo) {
    return repo.envFiles.length > 0;
  },
  async run(ctx) {
    const targets = extractLocalServiceTargets(ctx.repo);
    if (targets.length === 0) {
      return {
        status: 'skip',
        message: 'No localhost database/cache URLs found in .env files',
        evidence: [],
      };
    }

    /** @type {import('../types.js').CheckResult[]} */
    const notListening = [];
    /** @type {string[]} */
    const okServices = [];

    for (const t of targets) {
      const probe = await ctx.runner.checkPort(t.port);
      if (probe.inUse) {
        okServices.push(`${t.service} :${t.port} (${t.key})`);
      } else {
        const fix = ctx.repo.composeFiles.length > 0
          ? 'docker compose up -d'
          : `Start your local ${t.service} service on port ${t.port}`;
        notListening.push({
          id: `local-services:${t.port}`,
          title: `Local ${t.service}`,
          category: 'services',
          status: 'warn',
          message: `Nothing listening on localhost:${t.port} for ${t.key} (${t.service})`,
          evidence: [{ file: t.file, line: t.line, detail: `${t.key} → localhost:${t.port}` }],
          fix,
          explain:
            `Your ${t.file} configures ${t.key} to connect to a local ${t.service} instance on port ${t.port}, but no process is currently accepting connections there.`,
        });
      }
    }

    if (notListening.length === 0) {
      return {
        status: 'pass',
        message: `Local service endpoints reachable: ${okServices.join(', ')}`,
        evidence: targets.map((t) => ({ file: t.file, line: t.line, detail: `${t.key} → :${t.port}` })),
      };
    }

    return notListening;
  },
};
