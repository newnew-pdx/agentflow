import { readFile, stat } from 'node:fs/promises';
import { resolveAcceptanceProfile } from '../acceptance/acceptance-policy.js';
import { getRunDirectory, getTaskPacketPath, readStepState, writeJson } from '../workflow/step-store.js';
import { transitionStep } from '../workflow/step-transition.js';
import { runAcceptanceCheck, type CommandRunner } from './command-runner.js';
import type { VerificationResult } from './verification-result.js';
import { assertCurrentTaskApproved, sameHash, TaskApprovalError } from '../task/task-packet-integrity.js';
import type { ExecutorRunRecord } from '../executors/executor-run-store.js';

export type VerifyStepResult = { stateStatus: 'VERIFIED' | 'BLOCKED'; result: VerificationResult };

export async function verifyStep(stepId: string, projectRoot: string = process.cwd(), runner: CommandRunner = runAcceptanceCheck): Promise<VerifyStepResult | undefined> {
  const state = await readStepState(stepId);
  if (!state) return undefined;
  const runId = state.currentRunId;
  // Integrity failures intentionally happen before a receipt, transition, or acceptance process.
  const approved = await assertCurrentTaskApproved({ stepId, runId, taskPath: getTaskPacketPath(stepId, runId) });
  const task = approved.taskPacket;
  await assertExecutionChain(stepId, runId, approved.taskPacketHash, approved.hashAlgorithm, approved.canonicalizationVersion, state);
  const createdAt = new Date().toISOString();
  const blocked = async (reason: string): Promise<VerifyStepResult> => {
    const result: VerificationResult = { stepId, runId, createdAt, status: 'blocked', reason, commands: [], summary: { total: 0, passed: 0, failed: 0 } };
    await writeVerification(stepId, runId, result, state, 'BLOCKED');
    return { stateStatus: 'BLOCKED', result };
  };
  if (task.acceptanceCommands !== undefined) return blocked('legacy_acceptance_commands_rejected');
  if (!task.acceptanceProfile) return blocked('acceptance_policy_required');
  const policy = resolveAcceptanceProfile(task.acceptanceProfile, projectRoot);
  if (!policy.ok) return blocked(policy.reason);
  for (const check of policy.checks) {
    try { if (!(await stat(check.cwd)).isDirectory()) return blocked('acceptance_cwd_invalid'); }
    catch { return blocked('acceptance_cwd_invalid'); }
  }
  const commands = [];
  for (const check of policy.checks) {
    const result = await runner(check, task.acceptanceProfile);
    commands.push(result);
    if (result.status !== 'passed') break;
  }
  const passed = commands.filter((result) => result.status === 'passed').length;
  const failed = commands.length - passed;
  const result: VerificationResult = { stepId, runId, createdAt, status: failed === 0 ? 'passed' : 'failed', commands, summary: { total: commands.length, passed, failed } };
  const stateStatus = result.status === 'passed' ? 'VERIFIED' : 'BLOCKED';
  await writeVerification(stepId, runId, result, state, stateStatus);
  return { stateStatus, result };
}

async function writeVerification(stepId: string, runId: string, result: VerificationResult, state: NonNullable<Awaited<ReturnType<typeof readStepState>>>, stateStatus: 'VERIFIED' | 'BLOCKED'): Promise<void> {
  const now = new Date().toISOString();
  await writeJson(getTestsPath(stepId, runId), result);
  const transitioned = await transitionStep({ stepId, runId, expectedStatus: state.status, expectedRevision: state.revision ?? 0,
    event: stateStatus === 'VERIFIED' ? 'verification_passed' : 'verification_failed',
    patch: { verification: { status: result.status, verifiedAt: now, commands: result.summary.total, passed: result.summary.passed, failed: result.summary.failed } } });
  if (!transitioned.ok) throw new Error(`${transitioned.code}: ${transitioned.message}`);
}
export function getTestsPath(stepId: string, runId: string): string { return `${getRunDirectory(stepId, runId)}/tests.json`; }

async function assertExecutionChain(stepId: string, runId: string, hash: string, algorithm: 'sha256', version: 1, state: NonNullable<Awaited<ReturnType<typeof readStepState>>>): Promise<void> {
  if (!state.exportReceipt || state.exportReceipt.stepId !== stepId || state.exportReceipt.runId !== runId || state.exportReceipt.hashAlgorithm !== algorithm || state.exportReceipt.canonicalizationVersion !== version || !sameHash(state.exportReceipt.taskPacketHash, hash)) throw new TaskApprovalError('task_export_hash_mismatch', 'Export receipt does not match the currently approved TaskPacket. Export and execute again.');
  let record: ExecutorRunRecord;
  try { record = JSON.parse(await readFile(`${getRunDirectory(stepId, runId)}/executor-run.json`, 'utf8')) as ExecutorRunRecord; }
  catch { throw new TaskApprovalError('task_execution_hash_missing', 'Execution receipt is missing. Execute the current approved TaskPacket before verify.'); }
  if (record.stepId !== stepId || record.runId !== runId) throw new TaskApprovalError('task_approval_binding_mismatch', 'Execution receipt belongs to a different step or run.');
  if (record.hashAlgorithm !== algorithm || record.canonicalizationVersion !== version) throw new TaskApprovalError('task_hash_version_unsupported', 'Execution receipt uses an unsupported hash or canonicalization version. Execute the current TaskPacket again.');
  if (!record.taskPacketHash) throw new TaskApprovalError('task_execution_hash_missing', 'Execution receipt has no TaskPacket hash. Execute the current TaskPacket again.');
  if (!sameHash(record.taskPacketHash, hash)) throw new TaskApprovalError('task_execution_hash_mismatch', 'Execution receipt does not match the current approved TaskPacket. Execute it again before verify.');
}
