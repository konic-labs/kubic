// The release workflow's checks: a tag must name the manifest's version, CI
// must have passed on main for the commit, a published version must carry its
// shrinkwrap, its provenance and the dist-tag it was published under, and a
// release finished by hand must hold the tarball npm serves.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  ciState,
  registryProblems,
  tagProblems,
  tarballProblems,
} from './release-check.mjs';

describe('tagProblems', () => {
  it('accepts the tag of the manifest version', () => {
    assert.deepEqual(tagProblems('v0.1.3', '0.1.3'), []);
  });

  it('refuses a tag for another version, or without the v', () => {
    assert.match(tagProblems('v0.1.4', '0.1.3')[0], /v0\.1\.4.*0\.1\.3/);
    assert.equal(tagProblems('0.1.3', '0.1.3').length, 1);
    assert.equal(tagProblems('', '0.1.3').length, 1);
  });
});

describe('ciState', () => {
  const run = (overrides = {}) => ({
    headSha: 'abc',
    headBranch: 'main',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  });

  it('passes only on a green push run of main for the commit', () => {
    assert.equal(ciState([run()], 'abc'), 'passed');
    assert.equal(ciState([], 'abc'), 'missing');
    assert.equal(ciState([run({ headSha: 'def' })], 'abc'), 'missing');
    assert.equal(ciState([run({ headBranch: 'fix/x' })], 'abc'), 'missing');
    assert.equal(ciState([run({ event: 'pull_request' })], 'abc'), 'missing');
  });

  it('waits for a run that is still going', () => {
    for (const status of ['queued', 'in_progress', 'waiting']) {
      assert.equal(
        ciState([run({ status, conclusion: '' })], 'abc'),
        'running',
      );
    }
  });

  it('names how a run that did not pass ended', () => {
    for (const conclusion of ['failure', 'cancelled', 'timed_out', 'skipped']) {
      assert.equal(ciState([run({ conclusion })], 'abc'), conclusion);
    }
  });

  it('judges by the newest run', () => {
    assert.equal(
      ciState([run({ conclusion: 'failure' }), run()], 'abc'),
      'failure',
    );
  });
});

function published(overrides = {}) {
  return {
    name: 'kubic',
    version: '0.1.3',
    _hasShrinkwrap: true,
    'dist-tags': { latest: '0.1.2', next: '0.1.3' },
    dist: {
      attestations: {
        url: 'https://registry.npmjs.org/-/npm/v1/attestations/kubic@0.1.3',
        provenance: { predicateType: 'https://slsa.dev/provenance/v1' },
      },
    },
    ...overrides,
  };
}

describe('registryProblems', () => {
  it('accepts a version with its shrinkwrap, provenance and dist-tag', () => {
    assert.deepEqual(registryProblems(published(), '0.1.3', 'next'), []);
  });

  it('names a missing shrinkwrap', () => {
    const problems = registryProblems(
      published({ _hasShrinkwrap: undefined }),
      '0.1.3',
      'next',
    );
    assert.deepEqual(problems, ['kubic@0.1.3 has no npm-shrinkwrap.json']);
  });

  it('names a missing provenance attestation', () => {
    const problems = registryProblems(published({ dist: {} }), '0.1.3', 'next');
    assert.deepEqual(problems, [
      'kubic@0.1.3 carries no provenance attestation',
    ]);
  });

  it('names a dist-tag that points elsewhere', () => {
    const problems = registryProblems(
      published({ 'dist-tags': { latest: '0.1.2', next: '0.1.2' } }),
      '0.1.3',
      'next',
    );
    assert.deepEqual(problems, ["dist-tag 'next' is 0.1.2, not 0.1.3"]);
  });

  it('names a version the registry does not serve yet', () => {
    assert.deepEqual(registryProblems(undefined, '0.1.3', 'next'), [
      'kubic@0.1.3 is not on the registry',
    ]);
    assert.deepEqual(
      registryProblems(published({ version: '0.0.0-stage' }), '0.1.3', 'next'),
      ['kubic@0.1.3 is not on the registry'],
    );
  });
});

describe('tarballProblems', () => {
  const tarball = Buffer.from('the staged package');
  const sha512 = createHash('sha512').update(tarball).digest('base64');
  const served = published({ dist: { integrity: `sha512-${sha512}` } });

  it('accepts the tarball the registry serves', () => {
    assert.deepEqual(tarballProblems(served, '0.1.3', tarball), []);
  });

  it('refuses any other bytes, and a version without a checksum', () => {
    const other = [
      'the tarball is not the one the registry serves as kubic@0.1.3',
    ];
    assert.deepEqual(
      tarballProblems(served, '0.1.3', Buffer.from('another package')),
      other,
    );
    assert.deepEqual(tarballProblems(published(), '0.1.3', tarball), other);
  });

  it('refuses a version the registry does not serve', () => {
    assert.deepEqual(tarballProblems(undefined, '0.1.3', tarball), [
      'kubic@0.1.3 is not on the registry',
    ]);
  });
});
