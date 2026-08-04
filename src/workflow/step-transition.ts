import { getRunDirectory, readStepState, writeStepState } from './step-store.js';
import { isStepStatus, type StepState, type StepStatus, type StepTransitionAudit } from './step-state.js';
import { pathExists } from '../utils/fs.js';

export type StepTransitionEvent = 'approved' | 'fix_approved' | 'exported' | 'fix_exported' | 'execution_imported' | 'execution_failed' | 'verification_passed' | 'verification_failed' | 'review_approved' | 'review_changes_required' | 'review_replan_required' | 'review_rejected' | 'checkpoint_ready' | 'checkpoint_blocked' | 'completed' | 'fix_created' | 'replan_requested';
export const STEP_TRANSITIONS: Readonly<Record<StepStatus, Partial<Record<StepTransitionEvent, StepStatus>>>> = {
  DRAFT: { approved: 'APPROVED' }, APPROVED: { exported: 'EXPORTED' }, EXPORTED: { execution_imported: 'RESULT_IMPORTED', execution_failed: 'BLOCKED' }, RESULT_IMPORTED: { verification_passed: 'VERIFIED', verification_failed: 'BLOCKED' }, VERIFIED: { review_approved: 'REVIEW_APPROVED', review_changes_required: 'CHANGES_REQUIRED', review_replan_required: 'REPLAN_REQUIRED', review_rejected: 'REVIEW_REJECTED' }, BLOCKED: {}, REVIEW_APPROVED: { checkpoint_ready: 'CHECKPOINT_READY', checkpoint_blocked: 'CHECKPOINT_BLOCKED' }, CHANGES_REQUIRED: { fix_created: 'FIX_DRAFT' }, REPLAN_REQUIRED: { replan_requested: 'REPLAN_DRAFT' }, REVIEW_REJECTED: { fix_created: 'FIX_DRAFT' }, FIX_DRAFT: { fix_approved: 'FIX_APPROVED' }, FIX_APPROVED: { fix_exported: 'FIX_EXPORTED' }, FIX_EXPORTED: { execution_imported: 'RESULT_IMPORTED', execution_failed: 'BLOCKED' }, REPLAN_DRAFT: {}, CHECKPOINT_READY: { completed: 'COMPLETED' }, CHECKPOINT_BLOCKED: { checkpoint_ready: 'CHECKPOINT_READY' }, COMPLETED: {},
};
export type TransitionErrorCode = 'step_not_found' | 'current_run_not_found' | 'run_not_found' | 'stale_run_rejected' | 'state_unknown' | 'state_conflict' | 'transition_not_allowed' | 'state_write_failed' | 'transition_audit_failed';
type TransitionPatch = Partial<Pick<StepState, 'approvedAt' | 'taskApproval' | 'exportedAt' | 'exportReceipt' | 'gitBaseline' | 'importedAt' | 'executionResult' | 'review' | 'verification' | 'previousRunId' | 'fixCreatedAt' | 'fixSourceRunId' | 'fixFindingsCount' | 'replanRequestedAt' | 'replanSourceRunId' | 'checkpoint'>>;
export type TransitionStepInput = { stepId: string; runId: string; event: StepTransitionEvent; expectedStatus?: StepStatus; expectedRevision?: number; nextRunId?: string; patch?: TransitionPatch };
export type TransitionStepResult = { ok: true; changed: true; fromStepStatus: StepStatus; toStepStatus: StepStatus; revision: number } | { ok: false; code: TransitionErrorCode; message: string };
export type MetadataPatch = Pick<StepState, 'executorRun'> | Pick<StepState, 'gitCheck'>;
export type MetadataUpdateInput = { stepId: string; runId: string; expectedRevision: number; patch: MetadataPatch };
export type MetadataUpdateResult = { ok: true; state: StepState } | { ok: false; code: TransitionErrorCode; message: string };
const maxAuditEntries = 50;

/** The only production entry point for changing an existing step workflow status. */
export async function transitionStep(input: TransitionStepInput): Promise<TransitionStepResult> {
  const state = await readStepState(input.stepId);
  if (!state) return { ok: false, code: 'step_not_found', message: `Step ${input.stepId} not found.` };
  const invalid = validateCurrent(state, input.stepId, input.runId, input.expectedRevision);
  if (invalid) return rejectWithAudit(state, input, invalid);
  if (!(await pathExists(getRunDirectory(input.stepId, input.runId)))) return rejectWithAudit(state, input, { code: 'run_not_found', message: `Run ${input.stepId}/${input.runId} not found.` });
  if (!isStepStatus(state.status)) return rejectWithAudit(state, input, { code: 'state_unknown', message: `Step ${input.stepId} has an unknown status.` });
  if (input.expectedStatus && input.expectedStatus !== state.status) return rejectWithAudit(state, input, { code: 'state_conflict', message: `Expected ${input.expectedStatus}, found ${state.status}.` });
  if (input.patch && !isTransitionPatch(input.patch)) return rejectWithAudit(state, input, { code: 'state_conflict', message: 'Transition patch contains protected fields.' });
  const toStatus = STEP_TRANSITIONS[state.status][input.event];
  if (!toStatus) return rejectWithAudit(state, input, { code: 'transition_not_allowed', message: `${input.event} is not allowed from ${state.status}.` });
  if (input.nextRunId && !(await pathExists(getRunDirectory(input.stepId, input.nextRunId)))) return rejectWithAudit(state, input, { code: 'run_not_found', message: `Run ${input.stepId}/${input.nextRunId} not found.` });
  const audit = makeAudit(input, state.status, toStatus, 'applied');
  const next = withAudit({ ...state, ...input.patch, currentRunId: input.nextRunId ?? state.currentRunId, status: toStatus, updatedAt: new Date().toISOString(), revision: revisionOf(state) + 1 }, audit);
  try { await writeStepState(input.stepId, next); }
  catch { return { ok: false, code: 'transition_audit_failed', message: `Could not persist transition audit for ${input.stepId}.` }; }
  return { ok: true, changed: true, fromStepStatus: state.status, toStepStatus: toStatus, revision: next.revision! };
}

/** Narrow metadata-only write path used by executor and git evidence. */
export async function updateCurrentRunMetadata(input: MetadataUpdateInput): Promise<MetadataUpdateResult> {
  if (!isMetadataPatch(input.patch)) return { ok: false, code: 'state_conflict', message: 'Metadata patch contains protected fields.' };
  const state = await readStepState(input.stepId);
  if (!state) return { ok: false, code: 'step_not_found', message: `Step ${input.stepId} not found.` };
  const invalid = validateCurrent(state, input.stepId, input.runId, input.expectedRevision);
  if (invalid) return { ok: false, ...invalid };
  if (!(await pathExists(getRunDirectory(input.stepId, input.runId)))) return { ok: false, code: 'run_not_found', message: `Run ${input.stepId}/${input.runId} not found.` };
  const next: StepState = { ...state, ...input.patch, updatedAt: new Date().toISOString(), revision: revisionOf(state) + 1 };
  try { await writeStepState(input.stepId, next); }
  catch { return { ok: false, code: 'state_write_failed', message: `Could not persist metadata for ${input.stepId}.` }; }
  return { ok: true, state: next };
}

function validateCurrent(state: StepState, stepId: string, runId: string, expectedRevision?: number): { code: TransitionErrorCode; message: string } | undefined {
  if (!state.currentRunId) return { code: 'current_run_not_found', message: `Step ${stepId} has no current run.` };
  if (runId !== state.currentRunId) return { code: 'stale_run_rejected', message: `Run ${runId} is not current for ${stepId}.` };
  if (expectedRevision !== undefined && expectedRevision !== revisionOf(state)) return { code: 'state_conflict', message: `Expected revision ${expectedRevision}, found ${revisionOf(state)}.` };
  return undefined;
}
function revisionOf(state: StepState): number { return state.revision ?? 0; }
function isTransitionPatch(patch: TransitionPatch): boolean { const allowed = new Set(['approvedAt', 'taskApproval', 'exportedAt', 'exportReceipt', 'gitBaseline', 'importedAt', 'executionResult', 'review', 'verification', 'previousRunId', 'fixCreatedAt', 'fixSourceRunId', 'fixFindingsCount', 'replanRequestedAt', 'replanSourceRunId', 'checkpoint']); return Object.keys(patch).every((key) => allowed.has(key)); }
function isMetadataPatch(patch: MetadataPatch): boolean { const keys = Object.keys(patch); return keys.length > 0 && keys.every((key) => key === 'executorRun' || key === 'gitCheck'); }
function makeAudit(input: Pick<TransitionStepInput, 'stepId' | 'runId' | 'event'>, fromStepStatus: StepStatus | undefined, toStepStatus: StepStatus | undefined, result: StepTransitionAudit['result'], reasonCode?: string): StepTransitionAudit { return { stepId: input.stepId, runId: input.runId, event: input.event, fromStepStatus, toStepStatus, result, reasonCode, occurredAt: new Date().toISOString() }; }
function withAudit(state: StepState, audit: StepTransitionAudit): StepState { return { ...state, transitionAudit: [...(state.transitionAudit ?? []), audit].slice(-maxAuditEntries) }; }
async function rejectWithAudit(state: StepState, input: TransitionStepInput, failure: { code: TransitionErrorCode; message: string }): Promise<TransitionStepResult> { const next = withAudit({ ...state, updatedAt: new Date().toISOString(), revision: revisionOf(state) + 1 }, makeAudit(input, state.status, undefined, 'rejected', failure.code)); try { await writeStepState(input.stepId, next); } catch { return { ok: false, code: 'transition_audit_failed', message: `Could not persist rejected transition audit for ${input.stepId}.` }; } return { ok: false, ...failure }; }
