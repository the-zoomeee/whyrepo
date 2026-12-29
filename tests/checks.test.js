import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseComposeServices } from '../src/checks/docker-services.js';
import { parseEnvKeys } from '../src/checks/env-vars.js';
import { extractLeadingCommand } from '../src/checks/required-tools.js';
import { runDoctor } from '../src/engine.js';
import { makeFixtureRepo, makeMockRunner } from './helpers.js';

describe('runtime-node check', () => {
  it('passes when Node matches .nvmrc and engines', async () => {
    const repo = makeFixtureRepo({
      '.nvmrc': '20.11\n',
      'package.json': JSON.stringify({ name: 'demo', engines: { node: '>=20' } }),
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        nodeVersion: 'v20.11.4',
        only: ['runtime-node'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'pass');
      assert.match(report.results[0].message, /20\.11\.4/);
    } finally {
      repo.cleanup();
    }
  });

  it('fails with version-manager-aware fix hint on mismatch', async () => {
    const repo = makeFixtureRepo({
      '.nvmrc': '20.11.0\n',
      '.tool-versions': 'nodejs 20.11.0\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        nodeVersion: 'v18.17.0',
        env: { FNM_MULTISHELL_PATH: '/tmp/fnm' },
        only: ['runtime-node'],
        runner: makeMockRunner({ pathBins: { fnm: '/usr/bin/fnm' } }),
      });
      assert.equal(report.results[0].status, 'fail');
      assert.match(report.results[0].fix ?? '', /fnm install 20\.11\.0/);
    } finally {
      repo.cleanup();
    }
  });

  it('reads .mise.toml and LTS codenames', async () => {
    const repo = makeFixtureRepo({
      '.mise.toml': '[tools]\nnode = "22"\n',
      '.nvmrc': 'lts/jod\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        nodeVersion: 'v22.5.0',
        only: ['runtime-node'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'pass');
    } finally {
      repo.cleanup();
    }
  });
});

describe('Ruby and PHP ecosystem checks', () => {
  it('checks Ruby against the repository pin', async () => {
    const repo = makeFixtureRepo({
      'Gemfile': 'source "https://rubygems.org"\n',
      '.ruby-version': '3.3.1\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['ecosystem-ruby'],
        runner: makeMockRunner({
          commands: { 'ruby --version': { ok: true, stdout: 'ruby 3.3.1p0 (2024-04-23)' } },
        }),
      });
      assert.equal(report.results[0].status, 'pass');
      assert.match(report.results[0].message, /Ruby 3\.3\.1.*matches \.ruby-version/);
    } finally {
      repo.cleanup();
    }
  });

  it('reports a Ruby version mismatch', async () => {
    const repo = makeFixtureRepo({ '.ruby-version': '3.2.0\n' });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['ecosystem-ruby'],
        runner: makeMockRunner({
          commands: { 'ruby --version': { ok: true, stdout: 'ruby 3.3.1' } },
        }),
      });
      assert.equal(report.results[0].status, 'fail');
      assert.match(report.results[0].message, /does not match \.ruby-version/);
    } finally {
      repo.cleanup();
    }
  });

  it('checks PHP against the repository pin and reports missing PHP', async () => {
    const repo = makeFixtureRepo({
      'composer.json': JSON.stringify({ name: 'demo/app' }),
      '.php-version': '8.3.4\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['ecosystem-php'],
        runner: makeMockRunner({
          commands: { 'php --version': { ok: true, stdout: 'PHP 8.3.4 (cli)' } },
        }),
      });
      assert.equal(report.results[0].status, 'pass');
      assert.match(report.results[0].message, /PHP 8\.3\.4.*matches \.php-version/);
    } finally {
      repo.cleanup();
    }

    const missingRepo = makeFixtureRepo({ 'composer.json': '{"name":"demo/app"}' });
    try {
      const { report } = await runDoctor({
        cwd: missingRepo.dir,
        only: ['ecosystem-php'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'fail');
      assert.match(report.results[0].message, /PHP not found/);
      assert.match(report.results[0].fix ?? '', /php\.net/);
    } finally {
      missingRepo.cleanup();
    }
  });
});

describe('Java and .NET ecosystem checks', () => {
  it('checks for a Java JDK when Maven project files are present', async () => {
    const repo = makeFixtureRepo({ 'pom.xml': '<project />\n' });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['ecosystem-java'],
        runner: makeMockRunner({
          commands: { 'javac --version': { ok: true, stdout: 'javac 21.0.2' } },
        }),
      });
      assert.equal(report.results[0].status, 'pass');
      assert.match(report.results[0].message, /Java JDK 21\.0\.2/);
    } finally {
      repo.cleanup();
    }
  });

  it('reports a missing Java JDK with a useful project marker and install hint', async () => {
    const repo = makeFixtureRepo({ 'build.gradle.kts': 'plugins { java }\n' });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['ecosystem-java'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'fail');
      assert.match(report.results[0].message, /Java JDK not found/);
      assert.match(report.results[0].fix ?? '', /adoptium\.net/);
    } finally {
      repo.cleanup();
    }
  });

  it('checks the .NET SDK selected from the repository directory for global.json', async () => {
    const repo = makeFixtureRepo({
      'global.json': JSON.stringify({ sdk: { version: '8.0.100' } }),
      'App.csproj': '<Project />\n',
    });
    try {
      const baseRunner = makeMockRunner({
        commands: { 'dotnet --version': { ok: true, stdout: '8.0.204' } },
      });
      let commandCwd;
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['ecosystem-dotnet'],
        runner: {
          ...baseRunner,
          async run(cmd, args, options) {
            commandCwd = options?.cwd;
            return baseRunner.run(cmd, args, options);
          },
        },
      });
      assert.equal(report.results[0].status, 'pass');
      assert.match(report.results[0].message, /\.NET SDK 8\.0\.204/);
      assert.deepEqual(report.results[0].evidence, [{ file: 'global.json' }]);
      assert.equal(commandCwd, repo.dir);
    } finally {
      repo.cleanup();
    }
  });
});

describe('package-manager check', () => {
  it('fails when pnpm lockfile exists and pnpm is missing', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'demo', packageManager: 'pnpm@9.12.0' }),
      'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['package-manager'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'fail');
      assert.match(report.results[0].message, /pnpm not found/);
      assert.match(report.results[0].fix ?? '', /corepack enable/);
    } finally {
      repo.cleanup();
    }
  });

  it('warns on conflicting lockfiles', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'demo' }),
      'package-lock.json': '{}',
      'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['package-manager'],
        runner: makeMockRunner({
          pathBins: { pnpm: '/usr/bin/pnpm' },
          commands: { 'pnpm --version': { ok: true, stdout: '9.12.0' } },
        }),
      });
      const conflict = report.results.find((r) => r.id === 'package-manager:lockfiles');
      assert.ok(conflict);
      assert.equal(conflict.status, 'warn');
    } finally {
      repo.cleanup();
    }
  });
});

describe('dependencies check', () => {
  it('fails when node_modules is missing', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'demo', dependencies: { react: '^19.0.0' } }),
      'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['dependencies'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'fail');
      assert.equal(report.results[0].fix, 'pnpm install');
    } finally {
      repo.cleanup();
    }
  });

  it('warns when npm lockfile packages differ from installed lockfile', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'demo', dependencies: { react: '^19.0.0', zod: '^3.23.0' } }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { name: 'demo' },
          'node_modules/react': { version: '19.0.0' },
          'node_modules/zod': { version: '3.23.8' },
        },
      }),
      'node_modules/.package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          'node_modules/react': { version: '18.3.1' },
        },
      }),
      'node_modules/react/package.json': '{}',
      'node_modules/zod/package.json': '{}',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['dependencies'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'warn');
      assert.match(report.results[0].message, /zod \(missing\)/);
      assert.match(report.results[0].message, /react \(18\.3\.1 → 19\.0\.0\)/);
    } finally {
      repo.cleanup();
    }
  });

  it('passes when lockfile mtime is newer but npm package versions actually match', async () => {
    const lockContent = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        'node_modules/react': { version: '19.0.0' },
      },
    });
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'demo', dependencies: { react: '^19.0.0' } }),
      'package-lock.json': lockContent,
      'node_modules/.package-lock.json': lockContent,
      'node_modules/react/package.json': '{}',
    });
    try {
      // Simulate git checkout bumping lockfile mtime without changing versions
      const oldTime = new Date(Date.now() - 60_000);
      fs.utimesSync(path.join(repo.dir, 'node_modules/.package-lock.json'), oldTime, oldTime);
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['dependencies'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'pass');
      assert.match(report.results[0].message, /verified in sync/);
    } finally {
      repo.cleanup();
    }
  });

  it('falls back to mtime warning for non-npm lockfile when older', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'demo', dependencies: { react: '^19.0.0' } }),
      'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
      'node_modules/.modules.yaml': 'hoistedDependencies: {}\n',
      'node_modules/react/package.json': '{}',
    });
    try {
      const oldTime = new Date(Date.now() - 60_000);
      fs.utimesSync(path.join(repo.dir, 'node_modules/.modules.yaml'), oldTime, oldTime);
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['dependencies'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'warn');
      assert.match(report.results[0].message, /out of date/);
    } finally {
      repo.cleanup();
    }
  });
});

describe('env-vars check', () => {
  it('parses keys and never exposes secret values', async () => {
    const secret = 'SUPER_SECRET_TOKEN_XYZ_999';
    const keys = parseEnvKeys(`export API_KEY="${secret}"\n# comment\nEMPTY_KEY=\nPLACEHOLDER=YOUR_KEY_HERE\n`);
    assert.deepEqual(keys.map((k) => k.key), ['API_KEY', 'EMPTY_KEY', 'PLACEHOLDER']);
    assert.equal(keys[0].isEmpty, false);
    assert.equal(keys[1].isEmpty, true);
    assert.equal(keys[2].isPlaceholder, true);

    const repo = makeFixtureRepo({
      '.env.example': 'STRIPE_KEY=sk_test_...\nDATABASE_URL=postgres://localhost/app\nOPTIONAL_KEY=\n',
      '.env': `STRIPE_KEY=${secret}\nOPTIONAL_KEY=\n`,
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['env-vars'],
        env: {},
        runner: makeMockRunner(),
      });
      const json = JSON.stringify(report);
      assert.equal(json.includes(secret), false, 'secret value must NEVER appear in output');
      assert.equal(report.results[0].status, 'fail');
      assert.match(report.results[0].message, /DATABASE_URL/);
    } finally {
      repo.cleanup();
    }
  });
});

describe('docker-services and ports checks', () => {
  it('parses short, interpolated, and long port syntax', () => {
    const yaml = `
services:
  db:
    image: postgres:16
    ports:
      - "\${DB_PORT:-5432}:5432"
  redis:
    image: redis:7
    ports:
      - target: 6379
        published: 6380
`;
    const services = parseComposeServices(yaml, 'docker-compose.yml', {});
    assert.equal(services.length, 2);
    assert.equal(services[0].name, 'db');
    assert.equal(services[0].ports[0].host, 5432);
    assert.equal(services[1].ports[0].host, 6380);
  });

  it('reports docker stopped and busy port with owner', async () => {
    const repo = makeFixtureRepo({
      'docker-compose.yml': 'services:\n  db:\n    image: postgres:16\n    ports:\n      - "5432:5432"\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['docker-services', 'ports'],
        runner: makeMockRunner({
          commands: {
            'docker --version': { ok: true, stdout: 'Docker version 27.1.0' },
            'docker info': { ok: false, stderr: 'Cannot connect to Docker daemon' },
          },
          busyPorts: { 5432: 'postgres.exe (PID 1234)' },
        }),
      });
      const dockerRes = report.results.find((r) => r.id === 'docker-services');
      const portRes = report.results.find((r) => r.id === 'ports:5432');
      assert.equal(dockerRes?.status, 'fail');
      assert.match(dockerRes?.message ?? '', /not running/);
      assert.equal(portRes?.status, 'warn');
      assert.match(portRes?.message ?? '', /postgres\.exe \(PID 1234\)/);
    } finally {
      repo.cleanup();
    }
  });
});

describe('required-tools check', () => {
  it('extracts leading command cleanly and ignores builtins/npx/dotenv subcommands', () => {
    assert.equal(extractLeadingCommand('NODE_ENV=test stripe listen'), 'stripe');
    assert.equal(extractLeadingCommand('npx prisma migrate dev'), null);
    assert.equal(extractLeadingCommand('./scripts/build.sh'), null);
    assert.equal(extractLeadingCommand('@docker compose up'), 'docker');
    assert.equal(extractLeadingCommand('dotenv run -q -- stripe listen'), 'stripe');
    assert.equal(extractLeadingCommand('dotenv run -q -- next dev'), 'next');
  });

  it('ignores scoped npm CLI packages when node_modules is absent', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({
        name: 'demo',
        scripts: {
          lint: 'biome check . && manypkg check',
          release: 'changeset version',
        },
        devDependencies: {
          '@biomejs/biome': '^1.9.0',
          '@manypkg/cli': '^0.20.0',
          '@changesets/cli': '^2.27.0',
        },
      }),
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['required-tools'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'skip');
    } finally {
      repo.cleanup();
    }
  });

  it('flags missing script/Makefile tools and respects ignore rules', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({
        name: 'demo',
        scripts: {
          dev: 'echo starting && stripe listen',
          query: 'jq . package.json',
        },
      }),
      'Makefile': 'migrate:\n\tpsql $DATABASE_URL\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['required-tools'],
        config: { ignore: ['required-tools:jq'] },
        runner: makeMockRunner(),
      });
      const ids = report.results.map((r) => r.id).sort();
      assert.deepEqual(ids, ['required-tools:psql', 'required-tools:stripe']);
    } finally {
      repo.cleanup();
    }
  });
});

describe('monorepo and ecosystem checks', () => {
  it('detects workspace Node engine mismatch', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'root', workspaces: ['packages/*'], engines: { node: '>=18' } }),
      'packages/api/package.json': JSON.stringify({ name: '@repo/api', engines: { node: '>=22' } }),
      'packages/web/package.json': JSON.stringify({ name: '@repo/web', engines: { node: '>=18' } }),
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        nodeVersion: 'v20.11.0',
        only: ['monorepo-workspaces'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'fail');
      assert.match(report.results[0].message, /@repo\/api/);
    } finally {
      repo.cleanup();
    }
  });

  it('checks go.mod version requirement', async () => {
    const repo = makeFixtureRepo({
      'go.mod': 'module example.com/app\n\ngo 1.23\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['ecosystem-go'],
        runner: makeMockRunner({
          commands: { 'go version': { ok: true, stdout: 'go version go1.21.5 linux/amd64' } },
        }),
      });
      assert.equal(report.results[0].status, 'fail');
      assert.match(report.results[0].message, /1\.21\.5/);
    } finally {
      repo.cleanup();
    }
  });
});

describe('maintainer-hygiene check', () => {
  it('flags missing node pin, missing lockfile, and .env without .env.example (no secret leak)', async () => {
    const secret = 'SUPER_PRIVATE_ENV_SECRET_42';
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'demo', dependencies: { express: '^5.0.0' } }),
      '.env': `API_KEY=${secret}\nDB_URL=postgres://localhost/db\n`,
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        nodeVersion: 'v22.0.0',
        only: ['maintainer-hygiene'],
        runner: makeMockRunner(),
      });
      const json = JSON.stringify(report);
      assert.equal(json.includes(secret), false, 'secret value must NEVER appear');
      const ids = report.results.map((r) => r.id).sort();
      assert.deepEqual(ids, [
        'maintainer-hygiene:env-example',
        'maintainer-hygiene:lockfile',
        'maintainer-hygiene:node-pin',
      ]);
      const envHint = report.results.find((r) => r.id === 'maintainer-hygiene:env-example');
      assert.match(envHint?.message ?? '', /2 keys/);
    } finally {
      repo.cleanup();
    }
  });

  it('skips cleanly when repo has node pin, lockfile, and .env.example', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'demo', engines: { node: '>=20' }, dependencies: { express: '^5.0.0' } }),
      'package-lock.json': '{}',
      '.env.example': 'API_KEY=\n',
      '.env': 'API_KEY=abc\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['maintainer-hygiene'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'skip');
    } finally {
      repo.cleanup();
    }
  });
});

describe('env format & local-services checks', () => {
  it('flags duplicate env keys and malformed PORT/URL without exposing values', async () => {
    const secretUrl = 'postgres://user:TOP_SECRET_PASS@not a valid url';
    const repo = makeFixtureRepo({
      '.env.example': 'APP_PORT=3000\nDATABASE_URL=postgres://localhost:5432/db\n',
      '.env': `APP_PORT=abc\nAPP_PORT=3000\nDATABASE_URL=${secretUrl}\n`,
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['env-vars'],
        env: {},
        runner: makeMockRunner(),
      });
      const json = JSON.stringify(report);
      assert.equal(json.includes('TOP_SECRET_PASS'), false, 'secret must never leak');
      assert.equal(report.results[0].status, 'warn');
      assert.match(report.results[0].message, /APP_PORT \(expected integer port\)/);
      assert.match(report.results[0].message, /DATABASE_URL \(invalid URL format\)/);
      assert.match(report.results[0].message, /duplicates: APP_PORT/);
    } finally {
      repo.cleanup();
    }
  });

  it('probes localhost DB/Redis URLs in .env without leaking credentials', async () => {
    const secretCreds = 'postgres://admin:SECRET_PW_123@localhost:5432/app';
    const repo = makeFixtureRepo({
      '.env': `DATABASE_URL=${secretCreds}\nREDIS_URL=redis://127.0.0.1:6379\n`,
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['local-services'],
        runner: makeMockRunner({ busyPorts: { 6379: true } }),
      });
      const json = JSON.stringify(report);
      assert.equal(json.includes('SECRET_PW_123'), false, 'DB password must never leak');
      assert.equal(report.results.length, 1);
      assert.equal(report.results[0].id, 'local-services:5432');
      assert.equal(report.results[0].status, 'warn');
      assert.match(report.results[0].message, /Nothing listening on localhost:5432 for DATABASE_URL/);
    } finally {
      repo.cleanup();
    }
  });
});

describe('build-readiness, platform-compat, and ci-drift checks', () => {
  it('flags missing Prisma client and unbuilt workspace dist', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({
        name: 'root',
        workspaces: ['packages/*'],
        scripts: { build: 'turbo build' },
        dependencies: { '@prisma/client': '^6.0.0' },
      }),
      'prisma/schema.prisma': 'datasource db { provider = "postgresql" url = env("DATABASE_URL") }\n',
      'node_modules/.package-lock.json': '{}',
      'packages/core/package.json': JSON.stringify({
        name: '@acme/core',
        main: './dist/index.js',
        scripts: { build: 'tsc' },
      }),
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['build-readiness'],
        runner: makeMockRunner(),
      });
      const ids = report.results.map((r) => r.id).sort();
      assert.deepEqual(ids, ['build-readiness:prisma', 'build-readiness:workspaces']);
    } finally {
      repo.cleanup();
    }
  });

  it('detects cross-OS native .node addon mismatch via binary header', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'native-app' }),
    });
    try {
      const addonPath = path.join(repo.dir, 'node_modules/better-sqlite3/build/Release/better_sqlite3.node');
      fs.mkdirSync(path.dirname(addonPath), { recursive: true });
      // Write Linux ELF magic header (\x7fELF) while simulating Windows platform
      fs.writeFileSync(addonPath, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]));
      const { report } = await runDoctor({
        cwd: repo.dir,
        platform: 'win32',
        only: ['platform-compat'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].id, 'platform-compat:cross-os-addons');
      assert.equal(report.results[0].status, 'fail');
      assert.match(report.results[0].message, /linux native addon\(s\) on win32/);
    } finally {
      repo.cleanup();
    }
  });

  it('detects CI workflow and devcontainer Node version drift', async () => {
    const repo = makeFixtureRepo({
      '.nvmrc': '20.11.0\n',
      '.devcontainer/devcontainer.json': '{\n  // Node container\n  "image": "mcr.microsoft.com/devcontainers/javascript-node:20",\n  "forwardPorts": [3000],\n}\n',
      '.github/workflows/ci.yml': 'jobs:\n  test:\n    services:\n      postgres:\n        image: postgres:16\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: [22]\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        nodeVersion: 'v20.11.0',
        only: ['ci-drift'],
        runner: makeMockRunner(),
      });
      assert.ok(report.results.some((r) => r.id === 'ci-drift:.github/workflows/ci.yml'));
      assert.ok(report.results.some((r) => r.id === 'ci-drift:pin-mismatch'));
      assert.ok(report.results.some((r) => r.id === 'ci-drift:services'));
    } finally {
      repo.cleanup();
    }
  });

  it('detects repository pin drift for supported runtimes against GitHub Actions', async () => {
    const repo = makeFixtureRepo({
      '.nvmrc': '20\n',
      '.python-version': '3.12.3\n',
      'go.mod': 'module example.com/app\n\ngo 1.24\n',
      'Cargo.toml': '[package]\nname = "app"\nversion = "0.1.0"\nrust-version = "1.82"\n',
      '.java-version': '21\n',
      'global.json': JSON.stringify({ sdk: { version: '8.0.100', rollForward: 'latestMajor' } }),
      '.ruby-version': '3.3.2\n',
      '.php-version': '8.3\n',
      '.github/workflows/ci.yml': [
        'jobs:',
        '  test:',
        '    steps:',
        '      - uses: actions/setup-node@v4',
        '        with:',
        '          node-version: 20',
        '          python-version: 3.11',
        '          go-version: 1.23',
        '          rust-version: 1.80',
        '          java-version: 17',
        '          dotnet-version: 7.0.100',
        '          ruby-version: 3.2',
        '          php-version: 8.2',
      ].join('\n'),
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        nodeVersion: 'v20.11.0',
        only: ['ci-drift'],
        runner: makeMockRunner(),
      });
      for (const runtime of ['python', 'go', 'rust', 'java', 'dotnet', 'ruby', 'php']) {
        assert.ok(report.results.some((result) => result.id === `ci-drift:pin-mismatch:${runtime}`), `${runtime} drift should be reported`);
      }
      assert.ok(!report.results.some((result) => result.id === 'ci-drift:pin-mismatch'));
    } finally {
      repo.cleanup();
    }
  });

  it('accepts Python ranges, minimum Go/Rust versions, and .NET roll-forward', async () => {
    const repo = makeFixtureRepo({
      'pyproject.toml': '[project]\nrequires-python = ">=3.11,<3.13"\n',
      'go.mod': 'module example.com/app\n\ngo 1.23\n',
      'Cargo.toml': '[package]\nname = "app"\nversion = "0.1.0"\nrust-version = "1.80"\n',
      'global.json': JSON.stringify({ sdk: { version: '8.0.100', rollForward: 'latestPatch' } }),
      'composer.json': JSON.stringify({ require: { php: '^8.2' } }),
      '.github/workflows/ci.yml': [
        'jobs:',
        '  test:',
        '    steps:',
        '      - run: test',
        '        python-version: 3.12',
        '        go-version: 1.24.x',
        '        rust-version: 1.82',
        '        dotnet-version: 8.0.101',
        '        php-version: 8.3',
      ].join('\n'),
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['ci-drift'],
        runner: makeMockRunner(),
      });
      assert.equal(report.results[0].status, 'pass');
      assert.ok(!report.results.some((result) => result.id.includes('pin-mismatch')));
    } finally {
      repo.cleanup();
    }
  });

  it('respects the .NET default patch roll-forward feature band', async () => {
    const repo = makeFixtureRepo({
      'global.json': JSON.stringify({ sdk: { version: '8.0.100' } }),
      '.github/workflows/ci.yml': 'jobs:\n  test:\n    steps:\n      - run: test\n        dotnet-version: 8.0.300\n',
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['ci-drift'],
        runner: makeMockRunner(),
      });
      assert.ok(report.results.some((result) => result.id === 'ci-drift:pin-mismatch:dotnet'));
    } finally {
      repo.cleanup();
    }
  });

  it('reads runtime versions from devcontainer images and features', async () => {
    const repo = makeFixtureRepo({
      '.python-version': '3.12\n',
      'go.mod': 'module example.com/app\n\ngo 1.23\n',
      '.devcontainer/devcontainer.json': JSON.stringify({
        image: 'mcr.microsoft.com/devcontainers/python:1-3.11-bookworm',
        features: {
          'ghcr.io/devcontainers/features/go:1': { version: '1.24' },
        },
      }),
    });
    try {
      const { report } = await runDoctor({
        cwd: repo.dir,
        only: ['ci-drift'],
        runner: makeMockRunner(),
      });
      assert.ok(report.results.some((result) => result.id === 'ci-drift:pin-mismatch:python'));
      assert.ok(!report.results.some((result) => result.id === 'ci-drift:pin-mismatch:go'));
    } finally {
      repo.cleanup();
    }
  });
});
