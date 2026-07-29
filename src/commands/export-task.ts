import path from 'node:path';
import { pathExists } from '../utils/fs.js';
import { getTaskPacketPath, readStepState } from '../workflow/step-store.js';
import { transitionStep } from '../workflow/step-transition.js';

export async function exportTaskCommand(stepId: string): Promise<void> {
  const state = await readStepState(stepId);
  if (!state) {
    console.error(`Step ${stepId} not found.`);
    process.exitCode = 1;
    return;
  }

  const taskPath = getTaskPacketPath(stepId, state.currentRunId);
  if (!(await pathExists(taskPath))) {
    console.error(`TaskPacket not found: ${path.relative(process.cwd(), taskPath)}`);
    process.exitCode = 1;
    return;
  }

  const transitioned = await transitionStep({
    stepId, runId: state.currentRunId, expectedStatus: state.status, expectedRevision: state.revision ?? 0,
    event: state.status === 'FIX_APPROVED' ? 'fix_exported' : 'exported',
    patch: { exportedAt: new Date().toISOString() },
  });
  if (!transitioned.ok) { console.error(`${transitioned.code}: ${transitioned.message}`); process.exitCode = 1; return; }

  console.log('Task exported:');
  console.log(path.relative(process.cwd(), taskPath));
}
