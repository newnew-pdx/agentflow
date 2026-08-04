import path from 'node:path';
import { getTaskPacketPath, readStepState } from '../workflow/step-store.js';
import { transitionStep } from '../workflow/step-transition.js';
import { assertCurrentTaskApproved, TaskApprovalError } from '../task/task-packet-integrity.js';
import { captureGitBaseline } from '../git/git-inspector.js';

export type ExportTaskOptions = { approveMixedBaseline?: boolean };

export async function exportTaskCommand(stepId: string, options: ExportTaskOptions = {}): Promise<void> {
  const state = await readStepState(stepId);
  if (!state) {
    console.error(`Step ${stepId} not found.`);
    process.exitCode = 1;
    return;
  }

  const taskPath = getTaskPacketPath(stepId, state.currentRunId);
  let approved;
  try { approved = await assertCurrentTaskApproved({ stepId, runId: state.currentRunId, taskPath }); }
  catch (error) { reportApprovalError(error); return; }
  const exportedAt = new Date().toISOString();
  let gitBaseline;
  try { gitBaseline = await captureGitBaseline(process.cwd(), options); }
  catch (error) { console.error(error instanceof Error ? `git_baseline_failed: ${error.message}` : 'git_baseline_failed'); process.exitCode = 1; return; }

  const transitioned = await transitionStep({
    stepId, runId: state.currentRunId, expectedStatus: state.status, expectedRevision: state.revision ?? 0,
    event: state.status === 'FIX_APPROVED' ? 'fix_exported' : 'exported',
    patch: { exportedAt, gitBaseline, exportReceipt: { stepId, runId: state.currentRunId, taskPacketHash: approved.taskPacketHash, hashAlgorithm: approved.hashAlgorithm, canonicalizationVersion: approved.canonicalizationVersion, exportedAt } },
  });
  if (!transitioned.ok) { console.error(`${transitioned.code}: ${transitioned.message}`); process.exitCode = 1; return; }

  console.log('Task exported:');
  console.log(path.relative(process.cwd(), taskPath));
}

function reportApprovalError(error: unknown): void { console.error(error instanceof TaskApprovalError ? `${error.code}: ${error.message}` : 'task_approval_required: Current TaskPacket must be approved before export.'); process.exitCode = 1; }
