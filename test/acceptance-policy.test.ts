import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import test from 'node:test';
import path from 'node:path';
import { resolveAcceptanceProfile, resolvePolicyCwd } from '../src/acceptance/acceptance-policy.js';
import { taskPacketSchema } from '../src/protocols/task-packet.js';
import { createInitialTaskPacket } from '../src/workflow/task-packet-factory.js';
import { verifyStep } from '../src/verifier/verifier.js';
import { runAcceptanceCheck, type CommandRunner } from '../src/verifier/command-runner.js';
import type { ResolvedAcceptanceCheck } from '../src/acceptance/acceptance-policy.js';
import { withTemporaryDirectory } from './helpers/fixtures.js';
import { loadCanonicalTaskPacket } from '../src/task/task-packet-integrity.js';

const basePacket = {
  protocolVersion: 'agentflow.v1', stepId: 'S001', runId: 'R001', goal: 'test', scope: ['test'], outOfScope: [],
  contextFiles: [], constraints: [], requiresApproval: true, createdAt: '2026-01-01T00:00:00.000Z',
};

test('node.standard resolves fixed local checks in order and rejects cwd escapes', () => {
  const policy = resolveAcceptanceProfile('node.standard', 'C:/project with spaces');
  assert.equal(policy.ok, true);
  if (!policy.ok) return;
  assert.deepEqual(policy.checks.map((check) => [check.id, check.command, check.args]), [
    ['node.build', 'npm', ['run', 'build']], ['node.typecheck', 'npm', ['run', 'typecheck']], ['node.test', 'npm', ['test']],
  ]);
  assert.equal(resolvePolicyCwd('C:/project', '../outside'), undefined);
  assert.equal(resolvePolicyCwd('C:/project', 'child'), path.resolve('C:/project', 'child'));
  const maven = resolveAcceptanceProfile('maven.standard', 'C:/project with spaces');
  assert.equal(maven.ok, true);
  if (maven.ok) assert.deepEqual(maven.checks.map((check) => [check.command, check.args]), [['mvn', ['test']], ['mvn', ['verify']]]);
});

test('TaskPacket command injection fields are rejected by the strict schema', () => {
  const result = taskPacketSchema.safeParse({ ...basePacket, acceptanceProfile: 'node.standard', command: 'powershell.exe', args: ['&&', 'pwsh'] });
  assert.equal(result.success, false);
});

test('trusted generation writes node.standard, while verify never supplies a missing profile', async () => {
  assert.equal(createInitialTaskPacket({ stepId: 'S001', runId: 'R001', goal: 'test', createdAt: basePacket.createdAt }).acceptanceProfile, 'node.standard');
  await withVerificationFixture(basePacket, async (root, calls) => {
    const result = await verifyStep('S001', root, fakeRunner(calls));
    assert.equal(result?.result.reason, 'acceptance_policy_required');
    assert.equal(calls.length, 0);
  });
});

test('legacy acceptanceCommands are audited and blocked before any runner call', async () => {
  await withVerificationFixture({ ...basePacket, acceptanceCommands: ['npm test && powershell -Command bad'] }, async (root, calls) => {
    const result = await verifyStep('S001', root, fakeRunner(calls));
    assert.equal(result?.stateStatus, 'BLOCKED');
    assert.equal(result?.result.reason, 'legacy_acceptance_commands_rejected');
    assert.equal(calls.length, 0);
    const audit = JSON.parse(await readFile(path.join(root, '.agent/steps/S001/runs/R001/tests.json'), 'utf8')) as { stepId: string; runId: string; createdAt: string; status: string; reason: string; commands: unknown[]; summary: unknown };
    assert.deepEqual(audit, { stepId: 'S001', runId: 'R001', createdAt: audit.createdAt, status: 'blocked', reason: 'legacy_acceptance_commands_rejected', commands: [], summary: { total: 0, passed: 0, failed: 0 } });
  });
});

test('unknown profile blocks with zero execution and profile checks fail closed', async () => {
  await withVerificationFixture({ ...basePacket, acceptanceProfile: 'unknown.profile' }, async (root, calls) => {
    const result = await verifyStep('S001', root, fakeRunner(calls));
    assert.equal(result?.result.reason, 'acceptance_profile_unknown');
    assert.equal(calls.length, 0);
  });
  await withVerificationFixture({ ...basePacket, acceptanceProfile: 'node.standard' }, async (root, calls) => {
    const result = await verifyStep('S001', root, fakeRunner(calls, 'failed'));
    assert.equal(result?.stateStatus, 'BLOCKED');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.args.join(' '), 'run build');
    assert.equal(result?.result.commands[0]?.status, 'failed');
  });
});

test('timed-out check is audited as a failure and stops the profile', async () => {
  await withVerificationFixture({ ...basePacket, acceptanceProfile: 'node.standard' }, async (root, calls) => {
    const runner: CommandRunner = async (check, profileId) => {
      calls.push({ id: check.id, args: [...check.args] });
      return { profileId, checkId: check.id, command: check.command, args: [...check.args], cwd: check.cwd, timeoutMs: check.timeoutMs,
        startedAt: basePacket.createdAt, finishedAt: basePacket.createdAt, durationMs: 1, exitCode: null, signal: null, timedOut: true,
        status: 'timed_out', stdout: '', stderr: '', stdoutTruncated: false, stderrTruncated: false };
    };
    const result = await verifyStep('S001', root, runner);
    assert.equal(result?.result.commands[0]?.timedOut, true);
    assert.equal(result?.result.commands[0]?.status, 'timed_out');
    assert.equal(calls.length, 1);
  });
});

test('real runner times out a managed Windows process tree and its side effect stops', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const script = path.join(fixture.directory, 'spawn-child.cjs');
    const marker = path.join(fixture.directory, 'marker.txt');
    await writeFile(script, [
      "const { spawn } = require('node:child_process');",
      "const { appendFileSync } = require('node:fs');",
      "const child = spawn(process.execPath, ['-e', \"setInterval(() => require('node:fs').appendFileSync(process.argv[1], 'x'), 25)\", process.argv[2]], { stdio: 'ignore' });",
      'setInterval(() => {}, 1000);',
    ].join('\n'), 'utf8');
    const check: ResolvedAcceptanceCheck = { id: 'test.timeout', command: process.execPath, args: [script, marker], cwd: fixture.directory, timeoutMs: 1_000, tool: 'npm' };
    const result = await runAcceptanceCheck(check, 'test.profile');
    assert.equal(result.status, 'timed_out', result.stderr);
    assert.equal(result.timedOut, true);
    assert.equal(result.termination, 'taskkill_succeeded');
    const firstSize = (await stat(marker)).size;
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal((await stat(marker)).size, firstSize);
  });
});

function fakeRunner(calls: Array<{ id: string; args: string[] }>, outcome: 'passed' | 'failed' = 'passed'): CommandRunner {
  return async (check, profileId) => {
    calls.push({ id: check.id, args: [...check.args] });
    return { profileId, checkId: check.id, command: check.command, args: [...check.args], cwd: check.cwd, timeoutMs: check.timeoutMs,
      startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:00.001Z', durationMs: 1, exitCode: outcome === 'passed' ? 0 : 1,
      signal: null, timedOut: false, status: outcome, stdout: '', stderr: '', stdoutTruncated: false, stderrTruncated: false };
  };
}

async function withVerificationFixture(packet: object, callback: (root: string, calls: Array<{ id: string; args: string[] }>) => Promise<void>): Promise<void> {
  await withTemporaryDirectory(async (fixture) => {
    const run = path.join(fixture.directory, '.agent/steps/S001/runs/R001');
    await mkdir(run, { recursive: true });
    const taskPath = path.join(run, 'task.json');
    await writeFile(taskPath, JSON.stringify(packet), 'utf8');
    const canonical = await loadCanonicalTaskPacket(taskPath);
    const binding = { version: 1 as const, stepId: 'S001', runId: 'R001', taskPacketHash: canonical.hash, hashAlgorithm: canonical.hashAlgorithm, canonicalizationVersion: canonical.canonicalizationVersion, approvedAt: basePacket.createdAt };
    await writeFile(path.join(fixture.directory, '.agent/steps/S001/state.json'), JSON.stringify({ stepId: 'S001', status: 'RESULT_IMPORTED', goal: 'test', currentRunId: 'R001', createdAt: basePacket.createdAt, updatedAt: basePacket.createdAt, taskApproval: binding, exportReceipt: { ...binding, exportedAt: basePacket.createdAt } }), 'utf8');
    await writeFile(path.join(run, 'executor-run.json'), JSON.stringify({ stepId: 'S001', runId: 'R001', taskPacketHash: canonical.hash, hashAlgorithm: canonical.hashAlgorithm, canonicalizationVersion: canonical.canonicalizationVersion }), 'utf8');
    const originalCwd = process.cwd();
    process.chdir(fixture.directory);
    try {
      await callback(fixture.directory, []);
    } finally {
      process.chdir(originalCwd);
    }
  });
}
