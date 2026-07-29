import { generateReviewSummary } from '../review/review-summary.js';
import { createStepReviewSummary } from '../review/review-state.js';
import { runExists, writeReviewResult, writeReviewSummary } from '../review/review-store.js';
import type { ExecutionResult } from '../protocols/execution-result.js';
import type { ReviewResult } from '../protocols/review-result.js';
import { getExecutionResultPath, readStepState, writeJson } from '../workflow/step-store.js';
import { transitionStep } from '../workflow/step-transition.js';

export type ImportSuccess = {
  ok: true;
  savedPath: string;
  summaryPath?: string;
  warning?: string;
};

export type ImportFailure = {
  ok: false;
  message: string;
};

export type ImportResult = ImportSuccess | ImportFailure;

export async function importExecutionResultData(executionResult: ExecutionResult): Promise<ImportResult> {
  const state = await readStepState(executionResult.stepId);
  if (!state) {
    return { ok: false, message: `Step ${executionResult.stepId} not found.` };
  }

  const targetPath = getExecutionResultPath(executionResult.stepId, executionResult.runId);
  await writeJson(targetPath, executionResult);

  const now = new Date().toISOString();
  const transitioned = await transitionStep({ stepId: executionResult.stepId, runId: executionResult.runId,
    expectedStatus: state.status, expectedRevision: state.revision ?? 0, event: executionResult.status === 'completed' ? 'execution_imported' : 'execution_failed', patch: {
      importedAt: now, executionResult: {
      status: executionResult.status,
      suggestedNextAction: executionResult.suggestedNextAction,
      filesChangedCount: executionResult.filesChanged.length,
    } } });
  if (!transitioned.ok) return { ok: false, message: `${transitioned.code}: ${transitioned.message}` };

  return {
    ok: true,
    savedPath: targetPath,
    warning:
      state.currentRunId === executionResult.runId
        ? undefined
        : `Warning: importing result for run ${executionResult.runId}, while state currentRunId is ${state.currentRunId}.`,
  };
}

export async function importReviewResultData(review: ReviewResult): Promise<ImportResult> {
  const state = await readStepState(review.stepId);
  if (!state) {
    return { ok: false, message: `Step ${review.stepId} not found.` };
  }

  if (!(await runExists(review.stepId, review.runId))) {
    return { ok: false, message: `Run ${review.stepId}/${review.runId} not found.` };
  }

  const reviewPath = await writeReviewResult(review);
  const summaryPath = await writeReviewSummary(review, generateReviewSummary(review));
  const now = new Date().toISOString();

  const eventByVerdict = { approved: 'review_approved', changes_required: 'review_changes_required', replan_required: 'review_replan_required', rejected: 'review_rejected' } as const;
  const transitioned = await transitionStep({ stepId: review.stepId, runId: review.runId, expectedStatus: state.status, expectedRevision: state.revision ?? 0,
    event: eventByVerdict[review.verdict], patch: { review: createStepReviewSummary(review, now) } });
  if (!transitioned.ok) return { ok: false, message: `${transitioned.code}: ${transitioned.message}` };

  return {
    ok: true,
    savedPath: reviewPath,
    summaryPath,
    warning:
      state.currentRunId === review.runId
        ? undefined
        : `Warning: importing review for run ${review.runId}, while state currentRunId is ${state.currentRunId}.`,
  };
}
