import { readStepState } from './step-store.js';
import { decideWorkflowRecovery } from './workflow-events.js';
import { pathExists } from '../utils/fs.js';
import { getExecutionPromptPath, getRunDirectory } from './step-store.js';
import path from 'node:path';
import type { StepState } from './step-state.js';

export type WorkflowAction = {
  kind: 'export_task' | 'make_execute_prompt' | 'verify' | 'git_check' | 'make_review_prompt' | 'pause';
  risk: 'safe' | 'high';
  stepId: string;
  runId: string;
  requiresConfirmation: boolean;
  pauseReason?: string;
};

export async function decideNextWorkflowAction(stepId: string): Promise<WorkflowAction | undefined> {
  const state = await readStepState(stepId); if (!state) return undefined;
  const recovery = await decideWorkflowRecovery(stepId, state.currentRunId);
  if (recovery.kind === 'pause_corrupt' || recovery.kind === 'pause_uncertain') return pause(state, recovery.reason);
  if (state.status === 'DRAFT' || state.status === 'FIX_DRAFT') return pause(state, 'task_approval_required');
  if (state.status === 'APPROVED' || state.status === 'FIX_APPROVED') return action(state, 'export_task');

  const runDir = getRunDirectory(stepId, state.currentRunId);
  if (state.status === 'EXPORTED' || state.status === 'FIX_EXPORTED') {
    if (!(await pathExists(getExecutionPromptPath(stepId, state.currentRunId)))) return action(state, 'make_execute_prompt');
    return pause(state, 'external_execution_required');
  }
  if (state.status === 'RESULT_IMPORTED') return action(state, 'verify');
  if (state.status === 'VERIFIED') {
    if (!(await pathExists(path.join(runDir, 'git.json')))) return action(state, 'git_check');
    if (!(await pathExists(path.join(runDir, 'web-review-request.md')))) return action(state, 'make_review_prompt');
    return pause(state, 'external_review_required');
  }
  return pause(state, `manual_gate:${state.status.toLowerCase()}`);
}

function action(state: StepState, kind: Exclude<WorkflowAction['kind'], 'pause'>): WorkflowAction {
  return { kind, risk: 'safe', stepId: state.stepId, runId: state.currentRunId, requiresConfirmation: false };
}

function pause(state: StepState, pauseReason: string): WorkflowAction {
  return { kind: 'pause', risk: 'high', stepId: state.stepId, runId: state.currentRunId, requiresConfirmation: true, pauseReason };
}
