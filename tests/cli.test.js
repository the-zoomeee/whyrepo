import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { main } from '../src/cli.js';
import { makeFixtureRepo } from './helpers.js';

/**
 * Capture stdout/stderr from CLI main().
 * @param {string[]} argv
 * @param {string} [cwd]
 */
async function invokeCli(argv, cwd) {
  let stdout = '';
  let stderr = '';
  const code = await main(argv, {
    cwd,
    stdout: /** @type {any} */ ({ write: (/** @type {string} */ s) => { stdout += s; }, isTTY: false }),
    stderr: /** @type {any} */ ({ write: (/** @type {string} */ s) => { stderr += s; }, isTTY: false }),
  });
  return { code, stdout, stderr };
}

describe('CLI interface', () => {
  it('outputs valid JSON with --json and respects --ci exit codes', async () => {
    const repo = makeFixtureRepo({
      '.env.example': 'API_KEY=changeme\n',
      'package.json': JSON.stringify({ name: 'cli-test' }),
    });
    try {
      const res = await invokeCli(['--json', '--ci', '--cwd', repo.dir]);
      assert.equal(res.code, 1);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.repo.name, 'cli-test');
      assert.equal(parsed.schemaVersion, '1.0');
      assert.ok(parsed.summary.fail >= 1);
    } finally {
      repo.cleanup();
    }
  });

  it('explains a specific check with evidence', async () => {
    const repo = makeFixtureRepo({
      '.env.example': 'STRIPE_KEY=\n',
      'package.json': JSON.stringify({ name: 'explain-test' }),
    });
    try {
      const res = await invokeCli(['explain', 'env-vars', '--cwd', repo.dir]);
      assert.equal(res.code, 0);
      assert.match(res.stdout, /Environment variables/);
      assert.match(res.stdout, /What it checks:/);
      assert.match(res.stdout, /STRIPE_KEY/);
    } finally {
      repo.cleanup();
    }
  });

  it('generates redacted Markdown report without absolute path', async () => {
    const repo = makeFixtureRepo({
      '.env.example': 'DATABASE_URL=\n',
      'package.json': JSON.stringify({ name: 'report-test' }),
    });
    try {
      const res = await invokeCli(['report', '--cwd', repo.dir]);
      assert.equal(res.code, 0);
      assert.match(res.stdout, /## whyrepo diagnostic report/);
      assert.match(res.stdout, /`report-test`/);
      assert.equal(res.stdout.includes(repo.dir), false, 'report should omit absolute local path');
    } finally {
      repo.cleanup();
    }
  });

  it('loads JS config alongside JSON config and warns when JS config is skipped', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'both-cfg' }),
      'whyrepo.config.json': JSON.stringify({ ignore: ['maintainer-hygiene:node-pin'] }),
      'whyrepo.config.mjs': `
        export default {
          customChecks: [{
            id: 'custom-both',
            title: 'Custom Both',
            category: 'custom',
            description: 'demo',
            detect: () => true,
            run: async () => ({ status: 'pass', message: 'both configs loaded!' }),
          }],
        };
      `,
    });
    try {
      const untrusted = await invokeCli(['--cwd', repo.dir]);
      assert.match(untrusted.stdout, /skipped executing it/);
      assert.equal(untrusted.stdout.includes('both configs loaded!'), false);

      const trusted = await invokeCli(['--cwd', repo.dir, '--trust-config']);
      assert.match(trusted.stdout, /both configs loaded!/);
      assert.equal(trusted.stdout.includes('No Node.js version pinned'), false);
    } finally {
      repo.cleanup();
    }
  });

  it('skips untrusted JS config unless --trust-config is passed', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'cfg-test' }),
      'whyrepo.config.mjs': `
        export default {
          customChecks: [{
            id: 'custom-hello',
            title: 'Custom Hello',
            category: 'custom',
            description: 'demo',
            detect: () => true,
            run: async () => ({ status: 'pass', message: 'custom check ran!' }),
          }],
        };
      `,
    });
    try {
      const untrusted = await invokeCli(['--cwd', repo.dir]);
      assert.equal(untrusted.code, 0);
      assert.match(untrusted.stdout, /--trust-config/);
      assert.equal(untrusted.stdout.includes('custom check ran!'), false);

      const trusted = await invokeCli(['--cwd', repo.dir, '--trust-config']);
      assert.equal(trusted.code, 0);
      assert.match(trusted.stdout, /custom check ran!/);
    } finally {
      repo.cleanup();
    }
  });

  it('scaffolds starter config with init', async () => {
    const repo = makeFixtureRepo({});
    try {
      const res = await invokeCli(['init', '--cwd', repo.dir]);
      assert.equal(res.code, 0);
      assert.equal(fs.existsSync(path.join(repo.dir, 'whyrepo.config.json')), true);
    } finally {
      repo.cleanup();
    }
  });

  it('suggests --cwd when nested projects exist inside subdirectories', async () => {
    const repo = makeFixtureRepo({
      'README.md': '# Parent folder\n',
      'my-app-main/package.json': JSON.stringify({ name: 'nested-app' }),
      'my-app-main/.env.example': 'API_KEY=\n',
    });
    try {
      const res = await invokeCli(['--cwd', repo.dir]);
      assert.equal(res.code, 0);
      assert.match(res.stdout, /Found project\(s\) inside subdirectories:/);
      assert.match(res.stdout, /whyrepo --cwd .*my-app-main/);
    } finally {
      repo.cleanup();
    }
  });

  it('explains what was seen and checked in a non-manifest repo', async () => {
    const repo = makeFixtureRepo({
      'README.md': '# Prompts and workflows\n',
      'workflows/deploy.md': '# Deploy\n',
    });
    try {
      const res = await invokeCli(['--cwd', repo.dir]);
      assert.equal(res.code, 0);
      assert.match(res.stdout, /saw: 1 file \(\.md\), 1 folder/);
      assert.match(res.stdout, /Checked for: package\.json/);
    } finally {
      repo.cleanup();
    }
  });

  it('previews and applies safe fixes with fix --dry-run and fix --yes', async () => {
    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'fix-test' }),
      '.env.example': 'PORT=3000\nAPI_KEY=\n',
    });
    try {
      const dry = await invokeCli(['fix', '--dry-run', '--cwd', repo.dir]);
      assert.equal(dry.code, 0);
      assert.match(dry.stdout, /Dry run/);
      assert.match(dry.stdout, /Copy \.env\.example to \.env/);
      assert.equal(fs.existsSync(path.join(repo.dir, '.env')), false);

      const applied = await invokeCli(['fix', '--yes', '--cwd', repo.dir]);
      assert.equal(applied.code, 0);
      assert.equal(fs.existsSync(path.join(repo.dir, '.env')), true);
      assert.match(applied.stdout, /Created \.env from \.env\.example/);
    } finally {
      repo.cleanup();
    }
  });

  it('supports --help, --version, --list, --ci --strict, --only, --skip, init --js, and explain --json', async () => {
    const helpRes = await invokeCli(['--help']);
    assert.equal(helpRes.code, 0);
    assert.match(helpRes.stdout, /Usage:/);
    assert.match(helpRes.stdout, /whyrepo fix/);

    const verRes = await invokeCli(['--version']);
    assert.equal(verRes.code, 0);
    assert.match(verRes.stdout.trim(), /^\d+\.\d+\.\d+$/);

    const listRes = await invokeCli(['--list']);
    assert.equal(listRes.code, 0);
    assert.match(listRes.stdout, /runtime-node/);
    assert.match(listRes.stdout, /ci-drift/);

    const listJsonRes = await invokeCli(['--list', '--json']);
    assert.equal(listJsonRes.code, 0);
    const listParsed = JSON.parse(listJsonRes.stdout);
    assert.ok(Array.isArray(listParsed) && listParsed.length >= 17);

    const repo = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'strict-test' }),
    });
    try {
      // Only maintainer-hygiene (produces a warn for missing node pin), so --ci passes while --ci --strict fails
      const ciWarn = await invokeCli(['--only', 'maintainer-hygiene', '--ci', '--no-color', '--cwd', repo.dir]);
      assert.equal(ciWarn.code, 0);

      const ciStrict = await invokeCli(['--only', 'maintainer-hygiene', '--ci', '--strict', '--no-color', '--cwd', repo.dir]);
      assert.equal(ciStrict.code, 1);

      const skipAll = await invokeCli(['--only', 'maintainer-hygiene', '--skip', 'maintainer-hygiene', '--cwd', repo.dir]);
      assert.equal(skipAll.code, 0);

      const initJs = await invokeCli(['init', '--js', '--cwd', repo.dir]);
      assert.equal(initJs.code, 0);
      assert.equal(fs.existsSync(path.join(repo.dir, 'whyrepo.config.mjs')), true);

      const explainJson = await invokeCli(['explain', 'runtime-node', '--json', '--cwd', repo.dir]);
      assert.equal(explainJson.code, 0);
      const expParsed = JSON.parse(explainJson.stdout);
      assert.equal(expParsed.check.id, 'runtime-node');
    } finally {
      repo.cleanup();
    }
  });
});
