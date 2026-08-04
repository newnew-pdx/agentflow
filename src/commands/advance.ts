import { exportTaskCommand } from './export-task.js';
import { gitCheckCommand } from './git-check.js';
import { makeExecutePromptCommand } from './make-execute-prompt.js';
import { makeReviewPromptCommand } from './make-review-prompt.js';
import { verifyCommand } from './verify.js';
import { decideNextWorkflowAction, type WorkflowAction } from '../workflow/action-engine.js';
import { finishWorkflowAttempt, startWorkflowAttempt } from '../workflow/workflow-events.js';

/** Run exactly one action which the workflow has classified as locally safe. */
export async function advanceCommand(stepId: string): Promise<void> {
  await advanceOnce(stepId);
}

/** Decide and execute at most one safe local workflow action. */
export async function advanceOnce(stepId: string): Promise<WorkflowAction | undefined> {
  const action = await decideNextWorkflowAction(stepId);
  if (!action) {
    console.error(`Step ${stepId} not found.`);
    process.exitCode = 1;
    return undefined;
  }

  if (action.kind === 'pause') {
    console.log(`Paused: ${action.pauseReason ?? 'manual_gate'}`);
    return action;
  }

  await executeOne(action);
  return action;
}

async function executeOne(action: Exclude<WorkflowAction, { kind: 'pause' }>): Promise<void> {
  // Keep the dispatcher deliberately small: high-impact actions (including commit,
  // push, merge, and an external executor) are not WorkflowActions and cannot run here.
  const attempt = await startWorkflowAttempt({
    stepId: action.stepId,
    runId: action.runId,
    action: action.kind,
    impact: action.risk,
  });

  console.log(`Advancing ${action.stepId} / ${action.runId}: ${action.kind}`);
  try {
    await runSafeCommand(action);
    const failed = process.exitCode !== undefined && process.exitCode !== 0;
    await finishWorkflowAttempt(attempt, failed
      ? { status: 'failed', error: `${action.kind} reported a command failure.` }
      : { status: 'completed' });
  } catch (error: unknown) {
    await finishWorkflowAttempt(attempt, {
      status: 'failed',
      error: error instanceof Error ? error.message : `${action.kind} failed.`,
    });
    throw error;
  }
}

async function runSafeCommand(action: Exclude<WorkflowAction, { kind: 'pause' }>): Promise<void> {
  switch (action.kind) {
    case 'export_task': return exportTaskCommand(action.stepId);
    case 'make_execute_prompt': return makeExecutePromptCommand(action.stepId);
    case 'verify': return verifyCommand(action.stepId);
    case 'git_check': return gitCheckCommand(action.stepId);
    case 'make_review_prompt': return makeReviewPromptCommand(action.stepId);
  }
}
