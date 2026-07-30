import { getTaskPacketPath, readStepState } from '../workflow/step-store.js';
import { transitionStep } from '../workflow/step-transition.js';
import { loadCanonicalTaskPacket, TaskApprovalError } from '../task/task-packet-integrity.js';

export async function approveCommand(stepId: string): Promise<void> {
  const state = await readStepState(stepId);
  if (!state) {
    console.error(`Step ${stepId} not found.`);
    process.exitCode = 1;
    return;
  }

  let packet;
  try { packet = await loadCanonicalTaskPacket(getTaskPacketPath(stepId, state.currentRunId)); }
  catch (error) { reportApprovalError(error); return; }
  if (packet.taskPacket.stepId !== stepId) { console.error('task_packet_step_mismatch: TaskPacket stepId does not match this Step.'); process.exitCode = 1; return; }
  if (packet.taskPacket.runId !== state.currentRunId) { console.error('task_packet_run_mismatch: TaskPacket runId does not match the current Run.'); process.exitCode = 1; return; }
  const approvedAt = new Date().toISOString();

  const transitioned = await transitionStep({
    stepId, runId: state.currentRunId, expectedStatus: state.status, expectedRevision: state.revision ?? 0,
    event: state.status === 'FIX_DRAFT' ? 'fix_approved' : 'approved',
    patch: { approvedAt, taskApproval: { version: 1, stepId, runId: state.currentRunId, taskPacketHash: packet.hash, hashAlgorithm: packet.hashAlgorithm, canonicalizationVersion: packet.canonicalizationVersion, approvedAt } },
  });
  if (!transitioned.ok) { console.error(`${transitioned.code}: ${transitioned.message}`); process.exitCode = 1; return; }

  console.log(`Step ${stepId} approved.`);
  console.log(`Run: ${state.currentRunId}`);
  console.log(`Next action: export-task ${stepId}`);
}

function reportApprovalError(error: unknown): void { console.error(error instanceof TaskApprovalError ? `${error.code}: ${error.message}` : 'task_packet_invalid: TaskPacket cannot be approved.'); process.exitCode = 1; }
