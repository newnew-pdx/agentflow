import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { taskPacketSchema, type TaskPacket } from '../protocols/task-packet.js';
import { getTaskPacketPath, readStepState } from '../workflow/step-store.js';
import type { TaskApprovalBinding } from '../workflow/step-state.js';

export const TASK_HASH_ALGORITHM = 'sha256' as const;
export const CANONICALIZATION_VERSION = 1 as const;

export type CanonicalTaskPacket = { taskPacket: TaskPacket; canonicalJson: string; hash: string; hashAlgorithm: typeof TASK_HASH_ALGORITHM; canonicalizationVersion: typeof CANONICALIZATION_VERSION };
export type ApprovedTaskSnapshot = CanonicalTaskPacket & { taskPacketHash: string; approval: TaskApprovalBinding };

export class TaskApprovalError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'TaskApprovalError'; }
}

/** The only TaskPacket parser, canonicalizer, and hasher used by production paths. */
export async function loadCanonicalTaskPacket(taskPath: string): Promise<CanonicalTaskPacket> {
  let source: string;
  try { source = await readFile(taskPath, 'utf8'); }
  catch { throw new TaskApprovalError('task_packet_invalid', `TaskPacket cannot be read: ${taskPath}`); }
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  let raw: unknown;
  try { raw = JSON.parse(source); }
  catch { throw new TaskApprovalError('task_packet_invalid', 'TaskPacket contains malformed JSON.'); }
  const parsed = taskPacketSchema.safeParse(raw);
  if (!parsed.success) throw new TaskApprovalError('task_packet_invalid', `TaskPacket schema validation failed: ${parsed.error.issues[0]?.message ?? 'invalid packet'}`);
  const canonicalJson = canonicalize(parsed.data);
  const hash = `sha256:${createHash('sha256').update(canonicalJson, 'utf8').digest('hex')}`;
  return { taskPacket: parsed.data, canonicalJson, hash, hashAlgorithm: TASK_HASH_ALGORITHM, canonicalizationVersion: CANONICALIZATION_VERSION };
}

export async function assertCurrentTaskApproved(input: { stepId: string; runId: string; taskPath?: string }): Promise<ApprovedTaskSnapshot> {
  const state = await readStepState(input.stepId);
  if (!state) throw new TaskApprovalError('step_not_found', `Step ${input.stepId} not found.`);
  if (state.currentRunId !== input.runId) throw new TaskApprovalError('stale_run_rejected', `Run ${input.runId} is not current for ${input.stepId}.`);
  if (!['APPROVED', 'FIX_APPROVED', 'EXPORTED', 'FIX_EXPORTED', 'RESULT_IMPORTED'].includes(state.status)) throw new TaskApprovalError('task_approval_required', `Step ${input.stepId} is not in an approved workflow state.`);
  const approval = state.taskApproval;
  if (!approval) throw new TaskApprovalError('task_approval_missing', 'Task approval binding is missing. Replan or fix the task, then approve the current TaskPacket again.');
  if (approval.stepId !== input.stepId || approval.runId !== input.runId) throw new TaskApprovalError('task_approval_binding_mismatch', 'Task approval belongs to a different step or run.');
  if (approval.hashAlgorithm !== TASK_HASH_ALGORITHM || approval.canonicalizationVersion !== CANONICALIZATION_VERSION) throw new TaskApprovalError('task_hash_version_unsupported', 'Task approval uses an unsupported hash or canonicalization version. Reapprove the current TaskPacket.');
  const packet = await loadCanonicalTaskPacket(input.taskPath ?? getTaskPacketPath(input.stepId, input.runId));
  if (packet.taskPacket.stepId !== input.stepId) throw new TaskApprovalError('task_packet_step_mismatch', 'TaskPacket stepId does not match the requested Step.');
  if (packet.taskPacket.runId !== input.runId) throw new TaskApprovalError('task_packet_run_mismatch', 'TaskPacket runId does not match the current Run.');
  if (!sameHash(packet.hash, approval.taskPacketHash)) throw new TaskApprovalError('task_approval_stale', 'TaskPacket has changed since approval. Replan or fix the task, approve the current TaskPacket again, then rerun export and execution.');
  return { ...packet, taskPacketHash: packet.hash, approval };
}

export function canonicalize(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(object[key])}`).join(',')}}`;
  }
  throw new TaskApprovalError('task_packet_invalid', 'TaskPacket contains a non-JSON value.');
}

export function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8'); const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
