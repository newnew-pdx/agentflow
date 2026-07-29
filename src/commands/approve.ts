import { readStepState } from '../workflow/step-store.js';
import { transitionStep } from '../workflow/step-transition.js';

export async function approveCommand(stepId: string): Promise<void> {
  const state = await readStepState(stepId);
  if (!state) {
    console.error(`Step ${stepId} not found.`);
    process.exitCode = 1;
    return;
  }

  const transitioned = await transitionStep({
    stepId, runId: state.currentRunId, expectedStatus: state.status, expectedRevision: state.revision ?? 0,
    event: state.status === 'FIX_DRAFT' ? 'fix_approved' : 'approved',
    patch: { approvedAt: new Date().toISOString() },
  });
  if (!transitioned.ok) { console.error(`${transitioned.code}: ${transitioned.message}`); process.exitCode = 1; return; }

  console.log(`Step ${stepId} approved.`);
  console.log(`Run: ${state.currentRunId}`);
  console.log(`Next action: export-task ${stepId}`);
}
