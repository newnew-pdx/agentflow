import { randomUUID } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createDirectory } from '../utils/fs.js';
import { getRunDirectory } from './step-store.js';

export type ActionImpact = 'safe' | 'high';
export type WorkflowEventStatus = 'started' | 'completed' | 'failed' | 'uncertain';
export type WorkflowEvent = { version: 1; attemptId: string; stepId: string; runId: string; action: string; impact: ActionImpact; status: WorkflowEventStatus; occurredAt: string; inputHash?: string; outputPath?: string; error?: string };
export type RecoveryDecision = { kind: 'retry_safe' | 'already_finished' | 'pause_uncertain' | 'pause_corrupt'; reason: string; attempt?: WorkflowEvent };

export function getWorkflowEventsPath(stepId: string, runId: string): string { return path.join(getRunDirectory(stepId, runId), 'workflow-events.jsonl'); }

export async function startWorkflowAttempt(input: { stepId: string; runId: string; action: string; impact: ActionImpact; inputHash?: string }): Promise<WorkflowEvent> {
  const event: WorkflowEvent = { version: 1, attemptId: randomUUID(), ...input, status: 'started', occurredAt: new Date().toISOString() };
  await appendWorkflowEvent(event); return event;
}

export async function finishWorkflowAttempt(started: WorkflowEvent, result: { status: 'completed' | 'failed'; outputPath?: string; error?: string }): Promise<WorkflowEvent> {
  const event: WorkflowEvent = { ...started, ...result, occurredAt: new Date().toISOString() };
  await appendWorkflowEvent(event); return event;
}

export async function appendWorkflowEvent(event: WorkflowEvent): Promise<void> {
  const target = getWorkflowEventsPath(event.stepId, event.runId);
  await createDirectory(path.dirname(target));
  await appendFile(target, `${JSON.stringify(event)}\n`, 'utf8');
}

export async function decideWorkflowRecovery(stepId: string, runId: string): Promise<RecoveryDecision> {
  const read = await readWorkflowEvents(stepId, runId);
  if (!read.ok) return { kind: 'pause_corrupt', reason: read.reason };
  const latestByAttempt = new Map<string, WorkflowEvent>();
  for (const event of read.events) latestByAttempt.set(event.attemptId, event);
  const latest = [...latestByAttempt.values()].at(-1);
  if (!latest) return { kind: 'retry_safe', reason: 'No prior workflow attempt exists.' };
  if (latest.status === 'completed') return { kind: 'already_finished', reason: 'The latest attempt completed.', attempt: latest };
  if (latest.status === 'started' && latest.impact === 'high') return { kind: 'pause_uncertain', reason: 'A high-impact attempt started without a terminal event.', attempt: latest };
  if (latest.status === 'uncertain') return { kind: 'pause_uncertain', reason: 'The latest attempt is explicitly uncertain.', attempt: latest };
  return { kind: 'retry_safe', reason: 'The latest attempt is safe to retry.', attempt: latest };
}

async function readWorkflowEvents(stepId: string, runId: string): Promise<{ ok: true; events: WorkflowEvent[] } | { ok: false; reason: string }> {
  let source: string;
  try { source = await readFile(getWorkflowEventsPath(stepId, runId), 'utf8'); }
  catch (error: unknown) { if (isNodeError(error) && error.code === 'ENOENT') return { ok: true, events: [] }; return { ok: false, reason: 'Workflow event log cannot be read.' }; }
  const events: WorkflowEvent[] = [];
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try { const event = JSON.parse(line) as WorkflowEvent; if (event.version !== 1 || !event.attemptId || !event.action || !['safe', 'high'].includes(event.impact) || !['started', 'completed', 'failed', 'uncertain'].includes(event.status)) throw new Error(); events.push(event); }
    catch { return { ok: false, reason: `Workflow event log is invalid at line ${index + 1}.` }; }
  }
  return { ok: true, events };
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException { return error instanceof Error && 'code' in error; }
