export type VerificationCommandStatus = 'passed' | 'failed' | 'timed_out' | 'spawn_error';
export type VerificationStatus = 'passed' | 'failed' | 'blocked';
export type VerificationCommandResult = {
  profileId: string; checkId: string; command: string; args: string[]; cwd: string; timeoutMs: number;
  startedAt: string; finishedAt: string; durationMs: number; exitCode: number | null; signal: string | null;
  timedOut: boolean; status: VerificationCommandStatus; stdout: string; stderr: string;
  stdoutTruncated: boolean; stderrTruncated: boolean; termination?: 'not_requested' | 'taskkill_succeeded' | 'taskkill_failed'; error?: string;
};
export type VerificationResult = {
  stepId: string; runId: string; createdAt: string; status: VerificationStatus; reason?: string;
  commands: VerificationCommandResult[]; summary: { total: number; passed: number; failed: number };
};
