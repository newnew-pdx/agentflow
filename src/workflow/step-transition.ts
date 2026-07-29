import { getRunDirectory, readStepState, writeStepState } from './step-store.js';
import { isStepStatus, type StepState, type StepStatus } from './step-state.js';
import { pathExists } from '../utils/fs.js';

export type StepTransitionEvent =
  | 'approved' | 'fix_approved' | 'exported' | 'fix_exported'
  | 'execution_imported' | 'execution_failed' | 'verification_passed' | 'verification_failed'
  | 'review_approved' | 'review_changes_required' | 'review_replan_required' | 'review_rejected'
  | 'checkpoint_ready' | 'checkpoint_blocked' | 'completed' | 'fix_created' | 'replan_requested';

export const STEP_TRANSITIONS: Readonly<Record<StepStatus, Partial<Record<StepTransitionEvent, StepStatus>>>> = {
  DRAFT: { approved: 'APPROVED' }, APPROVED: { exported: 'EXPORTED' }, EXPORTED: { execution_imported: 'RESULT_IMPORTED', execution_failed: 'BLOCKED' },
  RESULT_IMPORTED: { verification_passed: 'VERIFIED', verification_failed: 'BLOCKED' }, VERIFIED: { review_approved: 'REVIEW_APPROVED', review_changes_required: 'CHANGES_REQUIRED', review_replan_required: 'REPLAN_REQUIRED', review_rejected: 'REVIEW_REJECTED' },
  BLOCKED: {}, REVIEW_APPROVED: { checkpoint_ready: 'CHECKPOINT_READY', checkpoint_blocked: 'CHECKPOINT_BLOCKED' }, CHANGES_REQUIRED: { fix_created: 'FIX_DRAFT' }, REPLAN_REQUIRED: { replan_requested: 'REPLAN_DRAFT' }, REVIEW_REJECTED: { fix_created: 'FIX_DRAFT' },
  FIX_DRAFT: { fix_approved: 'FIX_APPROVED' }, FIX_APPROVED: { fix_exported: 'FIX_EXPORTED' }, FIX_EXPORTED: { execution_imported: 'RESULT_IMPORTED', execution_failed: 'BLOCKED' },
  REPLAN_DRAFT: {}, CHECKPOINT_READY: { completed: 'COMPLETED' }, CHECKPOINT_BLOCKED: {}, COMPLETED: {},
};

export type TransitionErrorCode = 'step_not_found' | 'current_run_not_found' | 'run_not_found' | 'stale_run_rejected' | 'state_unknown' | 'state_conflict' | 'transition_not_allowed' | 'state_write_failed';
export type TransitionStepInput = { stepId: string; runId: string; event: StepTransitionEvent; expectedStatus?: StepStatus; nextRunId?: string; patch?: Partial<Omit<StepState, 'stepId' | 'status' | 'currentRunId' | 'createdAt'>> };
export type TransitionStepResult =
  | { ok: true; changed: true; fromStepStatus: StepStatus; toStepStatus: StepStatus }
  | { ok: false; code: TransitionErrorCode; message: string };

/** The only production entry point for changing an existing step workflow status. */
export async function transitionStep(input: TransitionStepInput): Promise<TransitionStepResult> {
  const state = await readStepState(input.stepId);
  if (!state) return reject('step_not_found', `Step ${input.stepId} not found.`);
  if (!isStepStatus(state.status)) return reject('state_unknown', `Step ${input.stepId} has an unknown status.`);
  if (!state.currentRunId) return reject('current_run_not_found', `Step ${input.stepId} has no current run.`);
  if (input.runId !== state.currentRunId) return reject('stale_run_rejected', `Run ${input.runId} is not current for ${input.stepId}.`);
  if (!(await pathExists(getRunDirectory(input.stepId, input.runId)))) return reject('run_not_found', `Run ${input.stepId}/${input.runId} not found.`);
  if (input.expectedStatus && input.expectedStatus !== state.status) return reject('state_conflict', `Expected ${input.expectedStatus}, found ${state.status}.`);
  const toStatus = STEP_TRANSITIONS[state.status][input.event];
  if (!toStatus) return reject('transition_not_allowed', `${input.event} is not allowed from ${state.status}.`);
  if (input.nextRunId && !(await pathExists(getRunDirectory(input.stepId, input.nextRunId)))) return reject('run_not_found', `Run ${input.stepId}/${input.nextRunId} not found.`);
  const next: StepState = { ...state, ...input.patch, currentRunId: input.nextRunId ?? state.currentRunId, status: toStatus, updatedAt: new Date().toISOString() };
  try { await writeStepState(input.stepId, next); }
  catch { return reject('state_write_failed', `Could not persist transition for ${input.stepId}.`); }
  return { ok: true, changed: true, fromStepStatus: state.status, toStepStatus: toStatus };
}

function reject(code: TransitionErrorCode, message: string): TransitionStepResult { return { ok: false, code, message }; }
