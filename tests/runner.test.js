import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isCommandAllowed, runSafeCommand } from '../src/runner.js';

describe('safe command runner', () => {
  it('allows known read-only version/info commands', () => {
    assert.equal(isCommandAllowed('node', ['--version']), true);
    assert.equal(isCommandAllowed('pnpm', ['--version']), true);
    assert.equal(isCommandAllowed('docker', ['info']), true);
    assert.equal(isCommandAllowed('docker', ['compose', 'version']), true);
    assert.equal(isCommandAllowed('git', ['--version']), true);
    assert.equal(isCommandAllowed('go', ['version']), true);
    assert.equal(isCommandAllowed('javac', ['--version']), true);
    assert.equal(isCommandAllowed('dotnet', ['--version']), true);
    assert.equal(isCommandAllowed('ruby', ['--version']), true);
    assert.equal(isCommandAllowed('php', ['--version']), true);
  });

  it('rejects arbitrary commands and unsafe arguments', async () => {
    assert.equal(isCommandAllowed('rm', ['-rf', '/']), false);
    assert.equal(isCommandAllowed('bash', ['-c', 'echo pwned']), false);
    assert.equal(isCommandAllowed('node', ['-e', 'process.exit(0)']), false);
    assert.equal(isCommandAllowed('npm', ['run', 'postinstall']), false);
    assert.equal(isCommandAllowed('docker', ['run', 'alpine']), false);

    await assert.rejects(
      () => runSafeCommand('node', ['-e', 'console.log(1)']),
      /Refusing to execute non-allow-listed command/
    );
  });

  it('executes allow-listed node and npm version commands cleanly', async () => {
    const nodeRes = await runSafeCommand('node', ['--version']);
    assert.equal(nodeRes.ok, true);
    assert.match(nodeRes.stdout, /^v?\d+\.\d+/);

    const npmRes = await runSafeCommand('npm', ['--version']);
    assert.equal(npmRes.ok, true);
    assert.match(npmRes.stdout, /^\d+\.\d+/);
  });
});
