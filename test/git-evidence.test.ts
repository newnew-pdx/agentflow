import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { captureGitBaseline, collectGitEvidence } from '../src/git/git-inspector.js';
import { withTemporaryGitRepository } from './helpers/fixtures.js';

test('a clean repository baseline records the execution starting point without inventing changes', async () => {
  await withTemporaryGitRepository(async (fixture) => {
    const baseline = await captureGitBaseline(fixture.directory);

    assert.equal(baseline.classification, 'clean');
    assert.equal(baseline.head, fixture.initialCommit);
    assert.equal(baseline.statusShort, '');
    assert.equal(baseline.branch.length > 0, true);
    assert.deepEqual(baseline.untracked, []);
  });
});

test('a mixed baseline requires explicit approval and preserves only safe fingerprints', async () => {
  await withTemporaryGitRepository(async (fixture) => {
    await writeFile(path.join(fixture.directory, 'README.md'), '# Existing user change\n', 'utf8');
    await writeFile(path.join(fixture.directory, 'existing-note.txt'), 'belongs to the user\n', 'utf8');

    const unapproved = await captureGitBaseline(fixture.directory);
    const approved = await captureGitBaseline(fixture.directory, { approveMixedBaseline: true });

    assert.equal(unapproved.classification, 'mixed-unapproved');
    assert.equal(approved.classification, 'mixed-approved');
    assert.match(unapproved.statusShort, /README\.md/);
    assert.match(unapproved.statusShort, /existing-note\.txt/);
    assert.equal(JSON.stringify(unapproved).includes('belongs to the user'), false);
    assert.equal(unapproved.untracked.some((file) => file.path === 'existing-note.txt'), true);
    assert.ok(unapproved.dirtyPatchHash);
    assert.match(unapproved.dirtyPatchHash, /^sha256:[0-9a-f]{64}$/);
  });
});

test('Git evidence renders safe untracked text but never writes binary or sensitive contents into the evidence bundle', async () => {
  await withTemporaryGitRepository(async (fixture) => {
    const baseline = await captureGitBaseline(fixture.directory);
    await writeStepState(fixture.directory, baseline);
    await writeFile(path.join(fixture.directory, 'notes.txt'), 'review this newly-created text file\n', 'utf8');
    await writeFile(path.join(fixture.directory, 'asset.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
    await writeFile(path.join(fixture.directory, '.env'), 'API_TOKEN=super-secret-value\n', 'utf8');

    const originalCwd = process.cwd();
    process.chdir(fixture.directory);
    try {
      const evidence = await collectGitEvidence('S001', fixture.directory);
      assert.ok(evidence);
      assert.ok(evidence.baseline);
      assert.equal(evidence.baseline.classification, 'clean');
      assert.deepEqual(evidence.incrementalFiles, ['.env', 'asset.bin', 'notes.txt']);
      assert.deepEqual(evidence.stagingFiles, ['asset.bin', 'notes.txt']);
      assert.equal(evidence.safety.sensitiveFilesDetected.includes('.env'), true);

      assert.ok(evidence.syntheticDiffPath);
      const syntheticDiff = await readFile(path.join(fixture.directory, evidence.syntheticDiffPath), 'utf8');
      assert.match(syntheticDiff, /review this newly-created text file/);
      assert.doesNotMatch(syntheticDiff, /super-secret-value/);
      assert.doesNotMatch(syntheticDiff, /asset\.bin[\s\S]*\x00/);

      const gitJson = await readFile(path.join(fixture.directory, '.agent/steps/S001/runs/R001/git.json'), 'utf8');
      assert.doesNotMatch(gitJson, /super-secret-value/);
      assert.doesNotMatch(gitJson, /review this newly-created text file/);
    } finally {
      process.chdir(originalCwd);
    }
  });
});

test('an explicitly approved mixed-baseline file remains a precise human staging target for a Fix Run', async () => {
  await withTemporaryGitRepository(async (fixture) => {
    const target = path.join(fixture.directory, 'docs/fix-note.md');
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, '# Existing approved note\n', 'utf8');
    const baseline = await captureGitBaseline(fixture.directory, { approveMixedBaseline: true });
    await writeStepState(fixture.directory, baseline);
    await writeFile(target, '# Existing approved note\n\n## Fix resolution\n', 'utf8');

    const originalCwd = process.cwd();
    process.chdir(fixture.directory);
    try {
      const evidence = await collectGitEvidence('S001', fixture.directory);
      assert.ok(evidence);
      assert.equal(evidence.baseline?.classification, 'mixed-approved');
      assert.deepEqual(evidence.incrementalFiles, []);
      assert.deepEqual(evidence.stagingFiles, ['docs/fix-note.md']);
      assert.match(evidence.safety.warnings.join('\n'), /explicitly approved baseline files/);
    } finally {
      process.chdir(originalCwd);
    }
  });
});

async function writeStepState(root: string, gitBaseline: unknown): Promise<void> {
  const runDirectory = path.join(root, '.agent/steps/S001/runs/R001');
  await mkdir(runDirectory, { recursive: true });
  await writeFile(path.join(root, '.agent/steps/S001/state.json'), JSON.stringify({
    stepId: 'S001',
    status: 'EXPORTED',
    goal: 'Collect Git evidence safely',
    currentRunId: 'R001',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 0,
    gitBaseline,
  }), 'utf8');
}
