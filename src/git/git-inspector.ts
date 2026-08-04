import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { getRunDirectory, readStepState, writeJson, writeText } from '../workflow/step-store.js';
import { updateCurrentRunMetadata } from '../workflow/step-transition.js';
import type { GitBaseline, GitEvidence } from './git-evidence.js';

const maxSyntheticTextBytes = 200_000;

export async function captureGitBaseline(cwd: string = process.cwd(), options: { approveMixedBaseline?: boolean } = {}): Promise<GitBaseline> {
  const [head, branch, statusShort, patch, untrackedPaths] = await Promise.all([
    runGitText(['rev-parse', '--verify', 'HEAD'], cwd), runGitText(['branch', '--show-current'], cwd), runGitText(['status', '--short', '--untracked-files=all'], cwd),
    runGitText(['diff', 'HEAD'], cwd), runGitText(['ls-files', '--others', '--exclude-standard'], cwd),
  ]);
  const untracked = await Promise.all(lines(untrackedPaths).map((file) => snapshotFile(cwd, file)));
  const changedFiles = collectChangedFiles(statusShort, await runGitText(['diff', '--name-only', 'HEAD'], cwd));
  const mixed = statusShort.trim().length > 0;
  return { capturedAt: new Date().toISOString(), head: head.trim(), branch: branch.trim(), statusShort, changedFiles,
    dirtyPatchHash: patch ? sha256(patch) : undefined, untracked,
    classification: !mixed ? 'clean' : options.approveMixedBaseline ? 'mixed-approved' : 'mixed-unapproved',
    approvedAt: mixed && options.approveMixedBaseline ? new Date().toISOString() : undefined };
}

export async function collectGitEvidence(stepId: string, cwd: string = process.cwd()): Promise<GitEvidence | undefined> {
  const state = await readStepState(stepId); if (!state) return undefined;
  const runId = state.currentRunId; const createdAt = new Date().toISOString();
  const isGitRepository = (await runGit(['rev-parse', '--is-inside-work-tree'], cwd)).exitCode === 0;
  if (!isGitRepository) return persist(stepId, runId, { stepId, runId, createdAt, isGitRepository: false, hasUncommittedChanges: false, changedFiles: [], statusShort: '', diffStat: '', incrementalFiles: [], stagingFiles: [], safety: { sensitiveFilesDetected: [], warnings: [] } }, state);
  const [branch, statusShort, diffNames, diffStat, untrackedPaths] = await Promise.all([
    runGitText(['branch', '--show-current'], cwd), runGitText(['status', '--short', '--untracked-files=all'], cwd), runGitText(['diff', '--name-only', 'HEAD'], cwd), runGitText(['diff', '--stat'], cwd), runGitText(['ls-files', '--others', '--exclude-standard'], cwd),
  ]);
  const changedFiles = collectChangedFiles(statusShort, diffNames).filter((file) => file !== '.agent' && !file.startsWith('.agent/')); const baseline = state.gitBaseline as GitBaseline | undefined;
  const baselineFiles = new Set(baseline?.changedFiles ?? []); const incrementalFiles = changedFiles.filter((file) => !baselineFiles.has(file));
  const approvedBaselineFiles = baseline?.classification === 'mixed-approved'
    ? changedFiles.filter((file) => baselineFiles.has(file) && !isSensitivePath(file)) : [];
  const sensitiveFiles = changedFiles.filter(isSensitivePath);
  const warnings = sensitiveFiles.map((file) => `Sensitive file path detected; diff content omitted from patch: ${file}`);
  if (!baseline) warnings.push('Git baseline is missing; scoped staging is unavailable.');
  if (baseline?.classification === 'mixed-unapproved') warnings.push('Mixed baseline is not approved; checkpoint must remain blocked.');
  if (approvedBaselineFiles.length > 0) warnings.push(`Staging includes explicitly approved baseline files: ${approvedBaselineFiles.join(', ')}.`);
  const safeFiles = [...new Set([...incrementalFiles.filter((file) => !isSensitivePath(file)), ...approvedBaselineFiles])].sort();
  const trackedPatch = safeFiles.length ? await runGitText(['diff', 'HEAD', '--', ...safeFiles], cwd) : '';
  const untracked = new Set(lines(untrackedPaths)); const textParts: string[] = [];
  for (const file of safeFiles.filter((file) => untracked.has(file))) { const text = await safeText(cwd, file); if (text !== undefined) textParts.push(syntheticAddition(file, text)); else warnings.push(`Untracked file content omitted: ${file}`); }
  const patch = [trackedPatch, ...textParts].filter(Boolean).join('\n'); const runDir = getRunDirectory(stepId, runId);
  const diffPatchPath = path.join(runDir, 'git-diff.patch'); const syntheticDiffPath = path.join(runDir, 'git-synthetic.patch');
  if (trackedPatch) await writeText(diffPatchPath, trackedPatch); if (textParts.length) await writeText(syntheticDiffPath, textParts.join('\n'));
  const evidence: GitEvidence = { stepId, runId, createdAt, isGitRepository: true, branch: branch.trim(), hasUncommittedChanges: statusShort.trim().length > 0, changedFiles, statusShort, diffStat,
    diffPatchPath: trackedPatch ? relative(cwd, diffPatchPath) : undefined, syntheticDiffPath: textParts.length ? relative(cwd, syntheticDiffPath) : undefined,
    baseline, incrementalFiles, stagingFiles: safeFiles, safety: { sensitiveFilesDetected: sensitiveFiles, warnings } };
  await writeJson(path.join(runDir, 'git-delta.json'), { baseline, incrementalFiles, stagingFiles: safeFiles, warnings });
  return persist(stepId, runId, evidence, state);
}

function collectChangedFiles(statusShort: string, diffNames: string): string[] { const files = new Set(lines(diffNames)); for (const line of lines(statusShort)) { const file = line.slice(3).trim().split(' -> ').at(-1); if (file) files.add(normalize(file)); } return [...files].sort(); }
function lines(text: string): string[] { return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map(normalize); }
function normalize(value: string): string { return value.replace(/\\/g, '/').replace(/^"|"$/g, ''); }
function sha256(value: string | Buffer): string { return `sha256:${createHash('sha256').update(value).digest('hex')}`; }
async function snapshotFile(cwd: string, file: string): Promise<GitBaseline['untracked'][number]> { const target = path.join(cwd, file); if (isSensitivePath(file)) { const info = await stat(target); return { path: file, sha256: sha256(await readFile(target)), size: info.size, kind: 'sensitive' }; } const content = await readFile(target); return { path: file, sha256: sha256(content), size: content.length, kind: content.includes(0) ? 'binary' : 'text' }; }
async function safeText(cwd: string, file: string): Promise<string | undefined> { if (isSensitivePath(file)) return undefined; const content = await readFile(path.join(cwd, file)); if (content.length > maxSyntheticTextBytes || content.includes(0)) return undefined; return content.toString('utf8'); }
function syntheticAddition(file: string, text: string): string { const body = text.split(/\r?\n/).map((line) => `+${line}`).join('\n'); return `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n${body}\n`; }
function relative(cwd: string, target: string): string { return path.relative(cwd, target).replace(/\\/g, '/'); }
export function isSensitivePath(filePath: string): boolean { const base = path.posix.basename(normalize(filePath).toLowerCase()); return base === '.env' || base.startsWith('.env.') || base === 'id_rsa' || base === 'id_ed25519' || ['.pem', '.key', '.p12', '.jks'].some((extension) => filePath.toLowerCase().endsWith(extension)); }
async function persist(stepId: string, runId: string, evidence: GitEvidence, state: NonNullable<Awaited<ReturnType<typeof readStepState>>>): Promise<GitEvidence> { await writeJson(path.join(getRunDirectory(stepId, runId), 'git.json'), evidence); const updated = await updateCurrentRunMetadata({ stepId, runId, expectedRevision: state.revision ?? 0, patch: { gitCheck: { checkedAt: new Date().toISOString(), branch: evidence.branch, changedFilesCount: evidence.changedFiles.length, hasUncommittedChanges: evidence.hasUncommittedChanges, sensitiveWarnings: evidence.safety.warnings } } }); if (!updated.ok) throw new Error(`${updated.code}: ${updated.message}`); return evidence; }
async function runGitText(args: string[], cwd: string): Promise<string> { return (await runGit(args, cwd)).stdout; }
function runGit(args: string[], cwd: string): Promise<{ exitCode: number; stdout: string; stderr: string }> { return new Promise((resolve) => { const child = spawn('git', args, { cwd, windowsHide: true }); let stdout = ''; let stderr = ''; child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); }); child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); }); child.on('error', (error) => resolve({ exitCode: 1, stdout, stderr: stderr + error.message })); child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr })); }); }
