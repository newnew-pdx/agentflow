import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { decideNextWorkflowAction } from '../src/workflow/action-engine.js';
import { startWorkflowAttempt } from '../src/workflow/workflow-events.js';
import { withTemporaryDirectory } from './helpers/fixtures.js';

test('action engine maps eligible states to exactly one safe action', async () => {
  await withTemporaryDirectory(async (fixture) => {
    await mkdir(path.join(fixture.directory, '.agent/steps/S001/runs/R001'), { recursive: true });
    const statePath = path.join(fixture.directory, '.agent/steps/S001/state.json');
    const write = async (status: string) => writeFile(statePath, JSON.stringify({ stepId: 'S001', status, goal: 'test', currentRunId: 'R001', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }), 'utf8');
    const cwd = process.cwd(); process.chdir(fixture.directory);
    try {
      await write('DRAFT'); assert.equal((await decideNextWorkflowAction('S001'))?.pauseReason, 'task_approval_required');
      await write('APPROVED'); assert.equal((await decideNextWorkflowAction('S001'))?.kind, 'export_task');
      await write('EXPORTED'); assert.equal((await decideNextWorkflowAction('S001'))?.kind, 'make_execute_prompt');
      await write('RESULT_IMPORTED'); assert.equal((await decideNextWorkflowAction('S001'))?.kind, 'verify');
      await write('VERIFIED'); assert.equal((await decideNextWorkflowAction('S001'))?.kind, 'git_check');
      await writeFile(path.join(fixture.directory, '.agent/steps/S001/runs/R001/git.json'), '{}', 'utf8');
      assert.equal((await decideNextWorkflowAction('S001'))?.kind, 'make_review_prompt');
      await writeFile(path.join(fixture.directory, '.agent/steps/S001/runs/R001/web-review-request.md'), '# review', 'utf8');
      assert.equal((await decideNextWorkflowAction('S001'))?.pauseReason, 'external_review_required');
    } finally { process.chdir(cwd); }
  });
});

test('an unfinished high-impact workflow event pauses even an otherwise safe action', async () => {
  await withTemporaryDirectory(async (fixture) => {
    await mkdir(path.join(fixture.directory, '.agent/steps/S001/runs/R001'), { recursive: true });
    await writeFile(path.join(fixture.directory, '.agent/steps/S001/state.json'), JSON.stringify({ stepId: 'S001', status: 'APPROVED', goal: 'test', currentRunId: 'R001', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }), 'utf8');
    const cwd = process.cwd(); process.chdir(fixture.directory);
    try {
      await startWorkflowAttempt({ stepId: 'S001', runId: 'R001', action: 'workspace_write', impact: 'high' });
      const action = await decideNextWorkflowAction('S001');
      assert.equal(action?.kind, 'pause');
      assert.match(action?.pauseReason ?? '', /high-impact attempt started/);
    } finally { process.chdir(cwd); }
  });
});

test('human-only gates are returned as high-risk pauses', async () => {
  await withTemporaryDirectory(async (fixture) => {
    await mkdir(path.join(fixture.directory, '.agent/steps/S001/runs/R001'), { recursive: true });
    await writeFile(path.join(fixture.directory, '.agent/steps/S001/state.json'), JSON.stringify({ stepId: 'S001', status: 'CHECKPOINT_READY', goal: 'test', currentRunId: 'R001', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }), 'utf8');
    const cwd = process.cwd(); process.chdir(fixture.directory);
    try {
      const action = await decideNextWorkflowAction('S001');
      assert.deepEqual(action && { kind: action.kind, risk: action.risk, requiresConfirmation: action.requiresConfirmation, pauseReason: action.pauseReason }, { kind: 'pause', risk: 'high', requiresConfirmation: true, pauseReason: 'manual_gate:checkpoint_ready' });
    } finally { process.chdir(cwd); }
  });
});
