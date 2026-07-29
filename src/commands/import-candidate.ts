import path from 'node:path';
import { extractCandidate, type CandidateExtractionResult } from '../candidate/candidate-extractor.js';
import { importExecutionResultData, importReviewResultData } from '../candidate/candidate-importer.js';
import { runIdSchema } from '../protocols/common.js';
import { readStepState } from '../workflow/step-store.js';

export async function importCandidateCommand(stepId: string, files: string[]): Promise<void> {
  let state;
  try {
    state = await readStepState(stepId);
  } catch {
    return fail(`current_run_not_found: Step ${stepId} has no valid currentRunId.`);
  }
  if (!state) return fail(`Step ${stepId} not found.`);
  if (!runIdSchema.safeParse(state.currentRunId).success) {
    return fail(`current_run_not_found: Step ${stepId} has no valid currentRunId.`);
  }

  const extracted = await extractCandidate({
    filePaths: files.map((file) => path.resolve(file)),
    expectedStepId: stepId,
    expectedRunId: state.currentRunId,
  });
  if (!extracted.ok) return failExtraction(extracted);

  const { candidate } = extracted;
  if (candidate.type === 'ExecutionResult') {
    const imported = await importExecutionResultData(candidate.value);
    if (!imported.ok) return fail(imported.message);
    if (imported.warning) console.warn(imported.warning);
    console.log('Candidate imported.');
    console.log('Type: ExecutionResult');
    console.log(`Step: ${candidate.value.stepId}`);
    console.log(`Run: ${candidate.value.runId}`);
    console.log(`Saved: ${toRelativePath(imported.savedPath)}`);
    console.log();
    console.log('Next:');
    console.log(`npm run dev -- verify ${candidate.value.stepId}`);
    console.log(`npm run dev -- git-check ${candidate.value.stepId}`);
    return;
  }
  if (candidate.type === 'ReviewResult') {
    const imported = await importReviewResultData(candidate.value);
    if (!imported.ok) return fail(imported.message);
    if (imported.warning) console.warn(imported.warning);
    console.log('Candidate imported.');
    console.log('Type: ReviewResult');
    console.log(`Step: ${candidate.value.stepId}`);
    console.log(`Run: ${candidate.value.runId}`);
    console.log(`Verdict: ${candidate.value.verdict}`);
    console.log(`Saved: ${toRelativePath(imported.savedPath)}`);
    if (imported.summaryPath) console.log(`Summary: ${toRelativePath(imported.summaryPath)}`);
    console.log();
    console.log('Next:');
    console.log(`npm run dev -- show-review ${candidate.value.stepId}`);
    if (candidate.value.verdict === 'changes_required') console.log(`npm run dev -- create-fix ${candidate.value.stepId}`);
    else if (candidate.value.verdict === 'replan_required') console.log(`npm run dev -- create-replan ${candidate.value.stepId}`);
    else if (candidate.value.verdict === 'approved') console.log(`npm run dev -- checkpoint ${candidate.value.stepId}`);
    else console.log(`npm run dev -- next-action ${candidate.value.stepId}`);
    return;
  }
  console.log('Candidate detected.');
  console.log('Type: TaskPacket candidate');
  console.log(`Use: npm run dev -- import-web-plan ${candidate.sourcePath}`);
}

function fail(message: string): void {
  console.error('Candidate import failed.');
  console.error(message);
  process.exitCode = 1;
}

function failExtraction(result: Extract<CandidateExtractionResult, { ok: false }>): void {
  console.error('Candidate import paused.');
  console.error(`Reason: ${result.reason}`);
  console.error(`Expected: ${result.expectedStepId}/${result.expectedRunId}`);
  for (const sourcePath of result.sourcePaths) console.error(`Source: ${sourcePath}`);
  if (result.actualStepId !== undefined) console.error(`Actual stepId: ${String(result.actualStepId)}`);
  if (result.actualRunId !== undefined) console.error(`Actual runId: ${String(result.actualRunId)}`);
  for (const issue of result.issues ?? []) console.error(`- ${issue.path}: ${issue.message}`);
  process.exitCode = 1;
}

function toRelativePath(targetPath: string): string {
  return path.relative(process.cwd(), targetPath).replace(/\\/g, '/');
}
