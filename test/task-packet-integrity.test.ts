import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { loadCanonicalTaskPacket } from '../src/task/task-packet-integrity.js';
import { exportTaskCommand } from '../src/commands/export-task.js';
import { runExecutorCommand } from '../src/commands/run-executor.js';
import { verifyStep } from '../src/verifier/verifier.js';
import { withTemporaryDirectory } from './helpers/fixtures.js';

const packet = { protocolVersion: 'agentflow.v1', stepId: 'S001', runId: 'R001', goal: 'Ship integrity', scope: ['src'], outOfScope: [], contextFiles: [], constraints: [], requiresApproval: true, createdAt: '2026-01-01T00:00:00.000Z' };

test('canonical TaskPacket hash ignores whitespace, BOM, and object key order', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const first = path.join(fixture.directory, 'one.json'); const second = path.join(fixture.directory, 'two.json');
    await writeFile(first, JSON.stringify(packet, null, 2), 'utf8');
    await writeFile(second, `\ufeff{\r\n  "scope": ["src"], "goal": "Ship integrity", "protocolVersion": "agentflow.v1", "stepId": "S001", "runId": "R001", "outOfScope": [], "contextFiles": [], "constraints": [], "requiresApproval": true, "createdAt": "2026-01-01T00:00:00.000Z"\r\n}`, 'utf8');
    const [left, right] = await Promise.all([loadCanonicalTaskPacket(first), loadCanonicalTaskPacket(second)]);
    assert.equal(left.hash, right.hash);
    assert.match(left.hash, /^sha256:[0-9a-f]{64}$/);
  });
});

test('canonical TaskPacket hash changes for semantic, array, and type changes', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const write = async (name: string, value: unknown) => { const target = path.join(fixture.directory, name); await writeFile(target, JSON.stringify(value), 'utf8'); return loadCanonicalTaskPacket(target); };
    const base = await write('base.json', packet);
    assert.notEqual(base.hash, (await write('goal.json', { ...packet, goal: 'Different goal' })).hash);
    assert.notEqual(base.hash, (await write('array.json', { ...packet, scope: ['a', 'src'] })).hash);
    assert.notEqual(base.hash, (await write('type.json', { ...packet, background: '1' })).hash);
  });
});

test('canonical loader rejects malformed and schema-invalid packets', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const malformed = path.join(fixture.directory, 'bad.json'); const invalid = path.join(fixture.directory, 'invalid.json');
    await mkdir(path.join(fixture.directory, 'unused'));
    await writeFile(malformed, '{', 'utf8'); await writeFile(invalid, JSON.stringify({ ...packet, scope: [] }), 'utf8');
    await assert.rejects(loadCanonicalTaskPacket(malformed), { name: 'TaskApprovalError' });
    await assert.rejects(loadCanonicalTaskPacket(invalid), { name: 'TaskApprovalError' });
  });
});

test('a changed approved TaskPacket cannot be exported, executed, or verified', async () => {
  await withApprovedPacketFixture(async ({ root, taskPath }) => {
    await writeFile(taskPath, JSON.stringify({ ...packet, goal: 'Changed after approval' }), 'utf8');

    const originalExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await exportTaskCommand('S001');
      assert.equal(process.exitCode, 1);
    } finally {
      process.exitCode = originalExitCode;
    }

    const state = JSON.parse(await readFile(path.join(root, '.agent/steps/S001/state.json'), 'utf8')) as { status: string; exportReceipt?: unknown };
    assert.equal(state.status, 'APPROVED');
    assert.equal(state.exportReceipt, undefined);
    await writeFile(path.join(root, '.agent/steps/S001/runs/R001/execution-request.md'), '# execute\n', 'utf8');
    process.exitCode = undefined;
    try {
      await runExecutorCommand('S001', { executor: 'dry-run' });
      assert.equal(process.exitCode, 1);
    } finally {
      process.exitCode = originalExitCode;
    }
    assert.equal(await exists(path.join(root, '.agent/steps/S001/runs/R001/executor-run.json')), false);
    await assert.rejects(verifyStep('S001', root), { name: 'TaskApprovalError', code: 'task_approval_stale' });
    assert.equal(await exists(path.join(root, '.agent/steps/S001/runs/R001/tests.json')), false);
  });
});

test('a reapproved TaskPacket still rejects an execution receipt from older content', async () => {
  await withApprovedPacketFixture(async ({ root, taskPath, statePath, canonical }) => {
    const changed = { ...packet, goal: 'Reapproved task content' };
    await writeFile(taskPath, JSON.stringify(changed), 'utf8');
    const current = await loadCanonicalTaskPacket(taskPath);
    await writeFile(statePath, JSON.stringify({
      stepId: 'S001', status: 'RESULT_IMPORTED', goal: 'test', currentRunId: 'R001', createdAt: packet.createdAt, updatedAt: packet.createdAt,
      taskApproval: { version: 1, stepId: 'S001', runId: 'R001', taskPacketHash: current.hash, hashAlgorithm: current.hashAlgorithm, canonicalizationVersion: current.canonicalizationVersion, approvedAt: packet.createdAt },
      exportReceipt: { stepId: 'S001', runId: 'R001', taskPacketHash: current.hash, hashAlgorithm: current.hashAlgorithm, canonicalizationVersion: current.canonicalizationVersion, exportedAt: packet.createdAt },
    }), 'utf8');
    await writeFile(path.join(root, '.agent/steps/S001/runs/R001/executor-run.json'), JSON.stringify({ stepId: 'S001', runId: 'R001', taskPacketHash: canonical.hash, hashAlgorithm: canonical.hashAlgorithm, canonicalizationVersion: canonical.canonicalizationVersion }), 'utf8');

    await assert.rejects(verifyStep('S001', root), { name: 'TaskApprovalError', code: 'task_execution_hash_mismatch' });
    assert.equal(await exists(path.join(root, '.agent/steps/S001/runs/R001/tests.json')), false);
  });
});

async function withApprovedPacketFixture(callback: (fixture: { root: string; taskPath: string; statePath: string; canonical: Awaited<ReturnType<typeof loadCanonicalTaskPacket>> }) => Promise<void>): Promise<void> {
  await withTemporaryDirectory(async (fixture) => {
    const runDirectory = path.join(fixture.directory, '.agent/steps/S001/runs/R001');
    const statePath = path.join(fixture.directory, '.agent/steps/S001/state.json');
    const taskPath = path.join(runDirectory, 'task.json');
    await mkdir(runDirectory, { recursive: true });
    await writeFile(taskPath, JSON.stringify(packet), 'utf8');
    const canonical = await loadCanonicalTaskPacket(taskPath);
    await writeFile(statePath, JSON.stringify({
      stepId: 'S001', status: 'APPROVED', goal: 'test', currentRunId: 'R001', createdAt: packet.createdAt, updatedAt: packet.createdAt,
      taskApproval: { version: 1, stepId: 'S001', runId: 'R001', taskPacketHash: canonical.hash, hashAlgorithm: canonical.hashAlgorithm, canonicalizationVersion: canonical.canonicalizationVersion, approvedAt: packet.createdAt },
    }), 'utf8');
    const originalCwd = process.cwd();
    process.chdir(fixture.directory);
    try { await callback({ root: fixture.directory, taskPath, statePath, canonical }); }
    finally { process.chdir(originalCwd); }
  });
}

async function exists(target: string): Promise<boolean> {
  try { await readFile(target); return true; } catch { return false; }
}
