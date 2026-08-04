import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';
import path from 'node:path';
import { STEP_TRANSITIONS, transitionStep, updateCurrentRunMetadata } from '../src/workflow/step-transition.js';
import { stepStatuses, type StepState } from '../src/workflow/step-state.js';
import { withTemporaryDirectory } from './helpers/fixtures.js';

test('state machine explicitly models every persisted status and has no self edges', () => {
  assert.deepEqual(Object.keys(STEP_TRANSITIONS).sort(), [...stepStatuses].sort());
  for (const [from, events] of Object.entries(STEP_TRANSITIONS)) for (const to of Object.values(events)) assert.notEqual(from, to);
});

test('applied and rejected transitions create bounded audit records', async () => {
  await withStateFixture('DRAFT', async (root) => {
    const applied = await transitionStep({ stepId: 'S001', runId: 'R001', event: 'approved', expectedRevision: 0 });
    assert.equal(applied.ok, true);
    const rejected = await transitionStep({ stepId: 'S001', runId: 'R001', event: 'approved', expectedRevision: 1 });
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.code, 'transition_not_allowed');
    const state = await readState(root);
    assert.deepEqual(state.transitionAudit?.map((entry) => [entry.event, entry.fromStepStatus, entry.toStepStatus, entry.result, entry.reasonCode]), [
      ['approved', 'DRAFT', 'APPROVED', 'applied', undefined],
      ['approved', 'APPROVED', undefined, 'rejected', 'transition_not_allowed'],
    ]);
    assert.equal(state.transitionAudit?.every((entry) => Boolean(entry.occurredAt) && !JSON.stringify(entry).match(/TOKEN|COOKIE|SECRET/i)), true);
  });
});

test('stale run and revision conflicts do not overwrite the latest state', async () => {
  await withStateFixture('DRAFT', async (root) => {
    const first = await transitionStep({ stepId: 'S001', runId: 'R001', event: 'approved', expectedRevision: 0 });
    assert.equal(first.ok, true);
    const stale = await updateCurrentRunMetadata({ stepId: 'S001', runId: 'R001', expectedRevision: 0, patch: { gitCheck: { checkedAt: '2026-01-01T00:00:00.000Z', changedFilesCount: 0, hasUncommittedChanges: false, sensitiveWarnings: [] } } });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.code, 'state_conflict');
    const state = await readState(root);
    assert.equal(state.status, 'APPROVED');
    assert.equal(state.currentRunId, 'R001');

    await mkdir(path.join(root, '.agent/steps/S001/runs/R002'));
    await writeFile(path.join(root, '.agent/steps/S001/state.json'), JSON.stringify({ ...state, currentRunId: 'R002', revision: 2 }), 'utf8');
    const staleRun = await updateCurrentRunMetadata({ stepId: 'S001', runId: 'R001', expectedRevision: 1, patch: { gitCheck: { checkedAt: '2026-01-01T00:00:00.000Z', changedFilesCount: 0, hasUncommittedChanges: false, sensitiveWarnings: [] } } });
    assert.equal(staleRun.ok, false);
    if (!staleRun.ok) assert.equal(staleRun.code, 'stale_run_rejected');
    assert.equal((await readState(root)).currentRunId, 'R002');
  });
});

test('metadata accepts only a current revision and whitelisted fields', async () => {
  await withStateFixture('EXPORTED', async (root) => {
    const updated = await updateCurrentRunMetadata({ stepId: 'S001', runId: 'R001', expectedRevision: 0, patch: { executorRun: { executor: 'dry-run', status: 'completed', runAt: '2026-01-01T00:00:00.000Z', rawOutputPath: 'run.md', warnings: [] } } });
    assert.equal(updated.ok, true);
    const illegal = await updateCurrentRunMetadata({ stepId: 'S001', runId: 'R001', expectedRevision: 1, patch: { status: 'BLOCKED' } as never });
    assert.equal(illegal.ok, false);
    const state = await readState(root);
    assert.equal(state.status, 'EXPORTED');
    assert.equal(state.currentRunId, 'R001');
    assert.equal(state.executorRun?.executor, 'dry-run');
  });
});

test('transition audit keeps the newest fifty records', async () => {
  await withStateFixture('DRAFT', async (root) => {
    for (let revision = 0; revision < 55; revision += 1) {
      const rejected = await transitionStep({ stepId: 'S001', runId: 'R001', event: 'review_approved', expectedRevision: revision });
      assert.equal(rejected.ok, false);
    }
    const state = await readState(root);
    assert.equal(state.transitionAudit?.length, 50);
    assert.equal(state.revision, 55);
  });
});

test('a corrected checkpoint can recover from CHECKPOINT_BLOCKED without bypassing review', async () => {
  await withStateFixture('CHECKPOINT_BLOCKED', async (root) => {
    const recovered = await transitionStep({ stepId: 'S001', runId: 'R001', event: 'checkpoint_ready', expectedRevision: 0 });
    assert.equal(recovered.ok, true);
    assert.equal((await readState(root)).status, 'CHECKPOINT_READY');
  });
});

async function withStateFixture(status: StepState['status'], callback: (root: string) => Promise<void>): Promise<void> {
  await withTemporaryDirectory(async (fixture) => {
    const run = path.join(fixture.directory, '.agent/steps/S001/runs/R001');
    await mkdir(run, { recursive: true });
    await writeFile(path.join(fixture.directory, '.agent/steps/S001/state.json'), JSON.stringify({ stepId: 'S001', status, goal: 'test', currentRunId: 'R001', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }), 'utf8');
    const originalCwd = process.cwd(); process.chdir(fixture.directory);
    try { await callback(fixture.directory); } finally { process.chdir(originalCwd); }
  });
}
async function readState(root: string): Promise<StepState> { return JSON.parse(await readFile(path.join(root, '.agent/steps/S001/state.json'), 'utf8')) as StepState; }
