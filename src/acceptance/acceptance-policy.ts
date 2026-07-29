import path from 'node:path';

export type AcceptanceCheckDefinition = Readonly<{
  id: string;
  command: string;
  args: readonly string[];
  cwd: string;
  timeoutMs: number;
  tool: 'npm' | 'maven';
}>;

export const maximumAcceptanceTimeoutMs = 10 * 60_000;

const checks: readonly AcceptanceCheckDefinition[] = [
  { id: 'node.build', command: 'npm', args: ['run', 'build'], cwd: '', timeoutMs: 120_000, tool: 'npm' },
  { id: 'node.typecheck', command: 'npm', args: ['run', 'typecheck'], cwd: '', timeoutMs: 120_000, tool: 'npm' },
  { id: 'node.test', command: 'npm', args: ['test'], cwd: '', timeoutMs: 120_000, tool: 'npm' },
  { id: 'maven.test', command: 'mvn', args: ['test'], cwd: '', timeoutMs: 180_000, tool: 'maven' },
  { id: 'maven.verify', command: 'mvn', args: ['verify'], cwd: '', timeoutMs: 300_000, tool: 'maven' },
];

const profiles: Readonly<Record<string, readonly string[]>> = {
  'node.standard': ['node.build', 'node.typecheck', 'node.test'],
  'maven.standard': ['maven.test', 'maven.verify'],
};

export type AcceptancePolicyError =
  | 'acceptance_profile_unknown'
  | 'acceptance_check_unknown'
  | 'acceptance_policy_invalid'
  | 'acceptance_cwd_invalid';

export function resolveAcceptanceProfile(profileId: string, projectRoot: string):
  | { ok: true; checks: ResolvedAcceptanceCheck[] }
  | { ok: false; reason: AcceptancePolicyError } {
  const ids = profiles[profileId];
  if (!ids) return { ok: false, reason: 'acceptance_profile_unknown' };
  const resolved: ResolvedAcceptanceCheck[] = [];
  for (const id of ids) {
    const definition = checks.find((check) => check.id === id);
    if (!definition) return { ok: false, reason: 'acceptance_check_unknown' };
    if (!Number.isFinite(definition.timeoutMs) || definition.timeoutMs <= 0 || definition.timeoutMs > maximumAcceptanceTimeoutMs) {
      return { ok: false, reason: 'acceptance_policy_invalid' };
    }
    const cwd = resolvePolicyCwd(projectRoot, definition.cwd);
    if (!cwd) return { ok: false, reason: 'acceptance_cwd_invalid' };
    resolved.push({ ...definition, args: [...definition.args], cwd });
  }
  return { ok: true, checks: resolved };
}

export type ResolvedAcceptanceCheck = Omit<AcceptanceCheckDefinition, 'cwd' | 'args'> & { cwd: string; args: string[] };

export function resolvePolicyCwd(projectRoot: string, policyCwd: string): string | undefined {
  if (path.isAbsolute(policyCwd)) return undefined;
  const root = path.resolve(projectRoot);
  const candidate = path.resolve(root, policyCwd);
  const relative = path.relative(root, candidate);
  if (relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) return candidate;
  return undefined;
}
