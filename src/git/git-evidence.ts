export type GitSafety = {
  sensitiveFilesDetected: string[];
  warnings: string[];
};

export type GitBaseline = {
  capturedAt: string;
  head: string;
  branch: string;
  statusShort: string;
  changedFiles: string[];
  dirtyPatchHash?: string;
  untracked: Array<{ path: string; sha256: string; size: number; kind: 'text' | 'binary' | 'sensitive' }>;
  classification: 'clean' | 'mixed-approved' | 'mixed-unapproved';
  approvedAt?: string;
};

export type GitEvidence = {
  stepId: string;
  runId: string;
  createdAt: string;
  isGitRepository: boolean;
  branch?: string;
  hasUncommittedChanges: boolean;
  changedFiles: string[];
  statusShort: string;
  diffStat: string;
  diffPatchPath?: string;
  syntheticDiffPath?: string;
  baseline?: GitBaseline;
  incrementalFiles: string[];
  stagingFiles: string[];
  safety: GitSafety;
};
