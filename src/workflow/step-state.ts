export const stepStatuses = [
  'DRAFT',
  'APPROVED',
  'EXPORTED',
  'RESULT_IMPORTED',
  'VERIFIED',
  'BLOCKED',
  'REVIEW_APPROVED',
  'CHANGES_REQUIRED',
  'REPLAN_REQUIRED',
  'REVIEW_REJECTED',
  'FIX_DRAFT',
  'FIX_APPROVED',
  'FIX_EXPORTED',
  'REPLAN_DRAFT',
  'CHECKPOINT_READY',
  'CHECKPOINT_BLOCKED',
  'COMPLETED',
] as const;

export type StepStatus = (typeof stepStatuses)[number];

export type StepExecutionSummary = {
  status: 'completed' | 'failed' | 'blocked';
  suggestedNextAction: 'review' | 'fix' | 'replan' | 'manual';
  filesChangedCount: number;
};

export type StepReviewSummary = {
  verdict: 'approved' | 'changes_required' | 'replan_required' | 'rejected';
  reviewedAt: string;
  findingsCount: number;
  highestSeverity: 'low' | 'medium' | 'high' | 'critical' | null;
  suggestedNextAction: 'commit' | 'fix' | 'replan' | 'manual';
  summary: string;
};

export type StepCheckpointSummary = {
  status: 'ready' | 'blocked' | 'warning';
  checkedAt: string;
  runId: string;
  summaryPath: string;
  commitMessagePath: string;
  blockingReasons: string[];
  warnings: string[];
};

export type StepExecutorRunSummary = {
  executor: string;
  status: 'completed' | 'failed' | 'blocked';
  runAt: string;
  rawOutputPath: string;
  exitCode?: number;
  timedOut?: boolean;
  warnings: string[];
};

export type TaskApprovalBinding = { version: 1; stepId: string; runId: string; taskPacketHash: string; hashAlgorithm: 'sha256'; canonicalizationVersion: 1; approvedAt: string };
export type StepExportReceipt = { stepId: string; runId: string; taskPacketHash: string; hashAlgorithm: 'sha256'; canonicalizationVersion: 1; exportedAt: string };
export type StepGitBaseline = { capturedAt: string; head: string; branch: string; statusShort: string; changedFiles: string[]; dirtyPatchHash?: string; untracked: Array<{ path: string; sha256: string; size: number; kind: 'text' | 'binary' | 'sensitive' }>; classification: 'clean' | 'mixed-approved' | 'mixed-unapproved'; approvedAt?: string };

export type StepTransitionAudit = {
  stepId: string;
  runId: string;
  event: string;
  fromStepStatus?: StepStatus;
  toStepStatus?: StepStatus;
  result: 'applied' | 'rejected' | 'no_op';
  reasonCode?: string;
  occurredAt: string;
};

export type StepState = {
  stepId: string;
  status: StepStatus;
  goal: string;
  currentRunId: string;
  createdAt: string;
  updatedAt: string;
  revision?: number;
  transitionAudit?: StepTransitionAudit[];
  approvedAt?: string;
  taskApproval?: TaskApprovalBinding;
  exportedAt?: string;
  exportReceipt?: StepExportReceipt;
  gitBaseline?: StepGitBaseline;
  importedAt?: string;
  executionResult?: StepExecutionSummary;
  review?: StepReviewSummary;
  verification?: {
    status: 'passed' | 'failed' | 'blocked';
    verifiedAt: string;
    commands: number;
    passed: number;
    failed: number;
  };
  gitCheck?: {
    checkedAt: string;
    branch?: string;
    changedFilesCount: number;
    hasUncommittedChanges: boolean;
    sensitiveWarnings: string[];
  };
  previousRunId?: string;
  fixCreatedAt?: string;
  fixSourceRunId?: string;
  fixFindingsCount?: number;
  replanRequestedAt?: string;
  replanSourceRunId?: string;
  checkpoint?: StepCheckpointSummary;
  executorRun?: StepExecutorRunSummary;
};

export function isStepStatus(value: unknown): value is StepStatus {
  return typeof value === 'string' && stepStatuses.includes(value as StepStatus);
}
