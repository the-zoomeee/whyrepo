import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareVersions, extractVersion, parseVersion, satisfiesRange } from '../src/semver.js';

describe('semver utilities', () => {
  it('parses full, partial, and v-prefixed versions', () => {
    assert.deepEqual(parseVersion('v20.11.1'), { major: 20, minor: 11, patch: 1, prerelease: [], raw: '20.11.1' });
    assert.deepEqual(parseVersion('20.11'), { major: 20, minor: 11, patch: 0, prerelease: [], raw: '20.11' });
    assert.deepEqual(parseVersion('22'), { major: 22, minor: 0, patch: 0, prerelease: [], raw: '22' });
    assert.equal(parseVersion('not-a-version'), null);
  });

  it('extracts versions from CLI output', () => {
    assert.equal(extractVersion('go version go1.22.5 windows/amd64')?.raw, '1.22.5');
    assert.equal(extractVersion('Python 3.12.4')?.raw, '3.12.4');
    assert.equal(extractVersion('rustc 1.81.0 (eeb90cda1 2024-09-04)')?.raw, '1.81.0');
  });

  it('compares versions including prerelease', () => {
    const a = parseVersion('20.11.0');
    const b = parseVersion('20.11.1');
    const pre = parseVersion('20.11.0-rc.1');
    assert.ok(a && b && pre);
    assert.equal(compareVersions(a, b), -1);
    assert.equal(compareVersions(b, a), 1);
    assert.equal(compareVersions(a, a), 0);
    assert.equal(compareVersions(pre, a), -1);
  });

  it('matches common Node engine and .nvmrc ranges', () => {
    assert.equal(satisfiesRange('20.11.1', '20'), true);
    assert.equal(satisfiesRange('20.11.1', '20.11'), true);
    assert.equal(satisfiesRange('20.11.1', 'v20.11.1'), true);
    assert.equal(satisfiesRange('20.11.1', '18'), false);
    assert.equal(satisfiesRange('20.11.1', '>=18.18.0 <22'), true);
    assert.equal(satisfiesRange('22.1.0', '>=18.18.0 <22'), false);
    assert.equal(satisfiesRange('20.11.1', '^20.10.0'), true);
    assert.equal(satisfiesRange('21.0.0', '^20.10.0'), false);
    assert.equal(satisfiesRange('20.11.5', '~20.11.0'), true);
    assert.equal(satisfiesRange('20.12.0', '~20.11.0'), false);
    assert.equal(satisfiesRange('22.0.0', '18 || 20 || >=22'), true);
    assert.equal(satisfiesRange('19.5.0', '18.0.0 - 20.0.0'), true);
    assert.equal(satisfiesRange('20.11.1', '20.x'), true);
    assert.equal(satisfiesRange('20.11.1', 'lts/*'), null);
  });
});
