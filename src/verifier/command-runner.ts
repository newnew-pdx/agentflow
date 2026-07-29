import { spawn } from 'node:child_process';
import type { ResolvedAcceptanceCheck } from '../acceptance/acceptance-policy.js';
import type { VerificationCommandResult } from './verification-result.js';

const defaultMaxOutputChars = 20_000;

export type CommandRunner = (check: ResolvedAcceptanceCheck, profileId: string) => Promise<VerificationCommandResult>;

export const runAcceptanceCheck: CommandRunner = async (check, profileId) => new Promise((resolve) => {
  const startedAt = new Date();
  let stdout = '';
  let stderr = '';
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let timedOut = false;
  let awaitingTermination = false;
  let termination: 'not_requested' | 'taskkill_succeeded' | 'taskkill_failed' = 'not_requested';
  let spawnError: string | undefined;
  let settled = false;
  const append = (current: string, chunk: Buffer, stream: 'stdout' | 'stderr'): string => {
    if (current.length >= defaultMaxOutputChars) { if (stream === 'stdout') stdoutTruncated = true; else stderrTruncated = true; return current; }
    const next = current + chunk.toString('utf8');
    if (next.length > defaultMaxOutputChars) { if (stream === 'stdout') stdoutTruncated = true; else stderrTruncated = true; return next.slice(0, defaultMaxOutputChars); }
    return next;
  };
  // npm and Maven wrappers are .cmd files on Windows. The adapter is local and
  // receives only policy-owned values; TaskPacket text never reaches it.
  const processSpec = process.platform === 'win32'
    ? { command: 'cmd.exe', args: ['/d', '/s', '/c', formatTrustedWindowsCommand(check.command, check.args)] }
    : { command: check.command, args: check.args };
  const child = spawn(processSpec.command, processSpec.args, { cwd: check.cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const finish = (exitCode: number | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    const finishedAt = new Date();
    resolve({ profileId, checkId: check.id, command: check.command, args: [...check.args], cwd: check.cwd, timeoutMs: check.timeoutMs,
      startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), durationMs: finishedAt.getTime() - startedAt.getTime(),
      exitCode, signal: null, timedOut, status: timedOut ? 'timed_out' : spawnError ? 'spawn_error' : exitCode === 0 ? 'passed' : 'failed',
      stdout, stderr: spawnError ? append(stderr, Buffer.from(spawnError), 'stderr') : stderr, stdoutTruncated, stderrTruncated, termination, error: spawnError });
  };
  child.stdout.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk, 'stdout'); });
  child.stderr.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk, 'stderr'); });
  child.once('error', (error) => { spawnError = error.message; if (!awaitingTermination) finish(null); });
  child.once('close', (code) => { if (!awaitingTermination) finish(code); });
  const timeout = setTimeout(() => {
    timedOut = true;
    if (process.platform !== 'win32') { child.kill(); finish(null); return; }
    awaitingTermination = true;
    void terminateProcessTree(child.pid).then((result) => {
      termination = result;
      awaitingTermination = false;
      if (result === 'taskkill_failed') child.kill();
      finish(null);
    });
  }, check.timeoutMs);
});

function formatTrustedWindowsCommand(command: string, args: readonly string[]): string {
  return [command, ...args].map(quoteWindowsArgument).join(' ');
}

function quoteWindowsArgument(value: string): string {
  if (/^[a-zA-Z0-9._:\\/:/=-]+$/.test(value)) return value;
  return `"${value.replace(/([\\"])/g, '\\$1')}"`;
}

function terminateProcessTree(pid: number | undefined): Promise<'not_requested' | 'taskkill_succeeded' | 'taskkill_failed'> {
  if (process.platform !== 'win32' || !pid) return Promise.resolve('not_requested');
  return new Promise((resolve) => {
    const killer = spawn('taskkill.exe', ['/pid', String(pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
    killer.once('error', () => resolve('taskkill_failed'));
    killer.once('close', (code) => resolve(code === 0 ? 'taskkill_succeeded' : 'taskkill_failed'));
  });
}
