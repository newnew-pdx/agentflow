import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { executionResultSchema, type ExecutionResult } from '../protocols/execution-result.js';
import { reviewResultSchema, type ReviewResult } from '../protocols/review-result.js';
import { taskPacketSchema, type TaskPacket } from '../protocols/task-packet.js';
import { detectCandidateType, type CandidateType, type ValidationIssue } from './candidate-detector.js';

export type CandidateExtractorReason = 'candidate_not_found' | 'candidate_ambiguous' | 'candidate_read_failed' | 'candidate_json_invalid' | 'candidate_protocol_unsupported' | 'candidate_schema_invalid' | 'candidate_step_mismatch' | 'candidate_run_mismatch';
export type ExtractedCandidate =
  | { sourcePath: string; type: 'ExecutionResult'; value: ExecutionResult }
  | { sourcePath: string; type: 'ReviewResult'; value: ReviewResult }
  | { sourcePath: string; type: 'TaskPacket'; value: TaskPacket };
export type CandidateExtractorInput = { filePaths: readonly string[]; expectedStepId: string; expectedRunId: string };
export type CandidateExtractionResult =
  | { ok: true; candidate: ExtractedCandidate; ignoredTemplatePaths: string[] }
  | { ok: false; reason: CandidateExtractorReason; sourcePaths: string[]; expectedStepId: string; expectedRunId: string; actualStepId?: unknown; actualRunId?: unknown; issues?: ValidationIssue[]; ignoredTemplatePaths: string[] };

/** Reads only supplied files and never writes state. */
export async function extractCandidate(input: CandidateExtractorInput): Promise<CandidateExtractionResult> {
  const paths = [...input.filePaths].map((filePath) => path.resolve(filePath)).sort(comparePaths);
  const ignoredTemplatePaths: string[] = [];
  const valid: ExtractedCandidate[] = [];
  for (const sourcePath of paths) {
    let source: string;
    try { source = await readFile(sourcePath, 'utf8'); } catch { return failure('candidate_read_failed', [sourcePath], input, ignoredTemplatePaths); }
    let value: unknown;
    try { value = parseCandidateSource(source); } catch { return failure('candidate_json_invalid', [sourcePath], input, ignoredTemplatePaths); }
    if (isTemplateCandidate(value)) { ignoredTemplatePaths.push(sourcePath); continue; }
    const type = detectCandidateType(value);
    if (type === 'unknown') return failure('candidate_protocol_unsupported', [sourcePath], input, ignoredTemplatePaths);
    const parsed = parseSupportedCandidate(type, value);
    if (!parsed.ok) return failure('candidate_schema_invalid', [sourcePath], input, ignoredTemplatePaths, { issues: parsed.issues });
    if (parsed.data.stepId !== input.expectedStepId) return failure('candidate_step_mismatch', [sourcePath], input, ignoredTemplatePaths, { actualStepId: parsed.data.stepId });
    if (parsed.data.runId !== input.expectedRunId) return failure('candidate_run_mismatch', [sourcePath], input, ignoredTemplatePaths, { actualRunId: parsed.data.runId });
    valid.push({ sourcePath, type, value: parsed.data } as ExtractedCandidate);
  }
  if (valid.length === 0) return failure('candidate_not_found', paths, input, ignoredTemplatePaths);
  if (valid.length !== 1) return failure('candidate_ambiguous', valid.map((candidate) => candidate.sourcePath), input, ignoredTemplatePaths);
  return { ok: true, candidate: valid[0]!, ignoredTemplatePaths };
}

export function stripUtf8Bom(source: string): string { return source.charCodeAt(0) === 0xfeff ? source.slice(1) : source; }

/** Accept an exact JSON response or exactly one fenced JSON object from an executor transcript. */
function parseCandidateSource(source: string): unknown {
  const normalized = stripUtf8Bom(source).trim();
  try { return JSON.parse(normalized); } catch { /* executor output may wrap its result in Markdown */ }
  const matches = [...normalized.matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/gi)];
  if (matches.length !== 1) throw new Error('Expected exactly one fenced JSON candidate.');
  return JSON.parse(matches[0]![1]!);
}

function parseSupportedCandidate(type: Exclude<CandidateType, 'unknown'>, value: unknown): { ok: true; data: ExecutionResult | ReviewResult | TaskPacket } | { ok: false; issues: ValidationIssue[] } {
  const result = type === 'ExecutionResult' ? executionResultSchema.safeParse(value) : type === 'ReviewResult' ? reviewResultSchema.safeParse(value) : taskPacketSchema.safeParse(value);
  return result.success ? { ok: true, data: result.data } : { ok: false, issues: result.error.issues.map((issue) => ({ path: issue.path.length ? issue.path.map(String).join('.') : '<root>', message: issue.message })) };
}

function isTemplateCandidate(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return value.template === true || value.isTemplate === true || value.placeholder === true;
}
function failure(reason: CandidateExtractorReason, sourcePaths: string[], input: CandidateExtractorInput, ignoredTemplatePaths: string[], extra: { actualStepId?: unknown; actualRunId?: unknown; issues?: ValidationIssue[] } = {}): CandidateExtractionResult {
  return { ok: false, reason, sourcePaths, expectedStepId: input.expectedStepId, expectedRunId: input.expectedRunId, ignoredTemplatePaths, ...extra };
}
function comparePaths(left: string, right: string): number { return left === right ? 0 : left < right ? -1 : 1; }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
