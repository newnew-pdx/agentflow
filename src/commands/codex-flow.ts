import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { extractCandidate } from '../candidate/candidate-extractor.js';
import { importExecutionResultData } from '../candidate/candidate-importer.js';
import { flowCommand } from './flow.js';
import { runExecutorCommand } from './run-executor.js';
import { getRunDirectory, readStepState, writeText } from '../workflow/step-store.js';
import { finishWorkflowAttempt, startWorkflowAttempt } from '../workflow/workflow-events.js';

export type CodexFlowOptions = { confirm?: boolean; maxActions?: string };

/**
 * Cross the explicit workspace-write gate once, then continue only through local,
 * deterministic actions. It never submits a review, checkpoints, or commits.
 */
export async function codexFlowCommand(stepId: string, options: CodexFlowOptions = {}): Promise<void> {
  if (options.confirm !== true) return pause('workspace_write_confirmation_required');

  await runExecutorCommand(stepId, { executor: 'codex', confirm: true, sandbox: 'workspace-write' });
  const state = await readStepState(stepId);
  if (!state) return pause('step_not_found');
  const runDir = getRunDirectory(stepId, state.currentRunId);
  const outputPath = path.join(runDir, 'executor-output.md');
  const executor = state.executorRun;
  if (!executor || executor.executor !== 'codex' || executor.status !== 'completed') return pause('codex_execution_not_completed');
  if (executor.timedOut || executor.warnings.length > 0) return pause('codex_execution_requires_review');

  const candidatePath = path.join(runDir, 'execution-result.candidate.md');
  const stdout = await readCodexStdout(outputPath);
  if (!stdout) return pause('codex_output_missing_stdout');
  await writeText(candidatePath, stdout);
  const extracted = await extractCandidate({ filePaths: [candidatePath], expectedStepId: stepId, expectedRunId: state.currentRunId });
  if (!extracted.ok) return pause(`candidate_${extracted.reason}`);
  if (extracted.candidate.type !== 'ExecutionResult') return pause(`unexpected_candidate_type:${extracted.candidate.type}`);

  const attempt = await startWorkflowAttempt({ stepId, runId: state.currentRunId, action: 'import_candidate', impact: 'safe' });
  try {
    const imported = await importExecutionResultData(extracted.candidate.value);
    if (!imported.ok) {
      await finishWorkflowAttempt(attempt, { status: 'failed', error: imported.message });
      return pause('execution_result_import_failed');
    }
    await finishWorkflowAttempt(attempt, { status: 'completed', outputPath: imported.savedPath });
  } catch (error: unknown) {
    await finishWorkflowAttempt(attempt, { status: 'failed', error: error instanceof Error ? error.message : 'Candidate import failed.' });
    throw error;
  }

  await flowCommand(stepId, { maxActions: options.maxActions });
}

function pause(reason: string): void {
  console.log(`Paused: ${reason}`);
}

function readCodexStdout(outputPath: string): Promise<string | undefined> {
  return readFile(outputPath, 'utf8').then((source) => {
    const match = /## Stdout\r?\n([\s\S]*?)\r?\n## Stderr/.exec(source);
    return match?.[1];
  }).catch(() => undefined);
}
