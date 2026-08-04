import assert from 'node:assert/strict';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { decideWorkflowRecovery, finishWorkflowAttempt, getWorkflowEventsPath, startWorkflowAttempt } from '../src/workflow/workflow-events.js';
import { withTemporaryDirectory } from './helpers/fixtures.js';

test('safe attempts can retry while completed attempts do not replay', async () => {
  await withEventFixture(async () => {
    assert.equal((await decideWorkflowRecovery('S001', 'R001')).kind, 'retry_safe');
    const started = await startWorkflowAttempt({ stepId: 'S001', runId: 'R001', action: 'build_context', impact: 'safe' });
    assert.equal((await decideWorkflowRecovery('S001', 'R001')).kind, 'retry_safe');
    await finishWorkflowAttempt(started, { status: 'completed', outputPath: 'context.md' });
    assert.equal((await decideWorkflowRecovery('S001', 'R001')).kind, 'already_finished');
  });
});

test('unfinished high-impact attempts and corrupt logs pause recovery', async () => {
  await withEventFixture(async (root) => {
    await startWorkflowAttempt({ stepId: 'S001', runId: 'R001', action: 'codex_workspace_write', impact: 'high' });
    assert.equal((await decideWorkflowRecovery('S001', 'R001')).kind, 'pause_uncertain');
    await appendFile(getWorkflowEventsPath('S001', 'R001'), '{bad}\n', 'utf8');
    assert.equal((await decideWorkflowRecovery('S001', 'R001')).kind, 'pause_corrupt');
  });
});

async function withEventFixture(callback: (root: string) => Promise<void>): Promise<void> {
  await withTemporaryDirectory(async (fixture) => {
    await mkdir(path.join(fixture.directory, '.agent/steps/S001/runs/R001'), { recursive: true });
    await writeFile(path.join(fixture.directory, '.agent/steps/S001/state.json'), JSON.stringify({ stepId: 'S001', status: 'DRAFT', goal: 'test', currentRunId: 'R001', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }), 'utf8');
    const cwd = process.cwd(); process.chdir(fixture.directory);
    try { await callback(fixture.directory); } finally { process.chdir(cwd); }
  });
}
