import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { extractCandidate } from '../src/candidate/candidate-extractor.js';
import { runCli } from './helpers/cli.js';
import { withTemporaryDirectory } from './helpers/fixtures.js';

const target = { expectedStepId: 'S001', expectedRunId: 'R001' };

test('extracts one valid candidate, including a UTF-8 BOM', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const file = await writeCandidate(fixture.directory, 'result.json', result());
    const bom = await writeCandidate(fixture.directory, 'bom.json', result(), '\ufeff');
    assert.equal((await extractCandidate({ ...target, filePaths: [file] })).ok, true);
    assert.equal((await extractCandidate({ ...target, filePaths: [bom] })).ok, true);
  });
});

test('extracts one ExecutionResult fenced in an executor transcript', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const candidate = result({ stepId: 'S001', runId: 'R001' });
    const target = path.join(fixture.directory, 'executor-output.md');
    await writeFile(target, `# Executor Output\n\n\`\`\`json\n${JSON.stringify(candidate)}\n\`\`\`\n`, 'utf8');
    const outcome = await extractCandidate({ filePaths: [target], expectedStepId: 'S001', expectedRunId: 'R001' });
    assert.equal(outcome.ok, true);
    if (outcome.ok) assert.equal(outcome.candidate.type, 'ExecutionResult');
  });
});

test('ignores explicit templates but never treats a generic type field as a template', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const valid = await writeCandidate(fixture.directory, 'valid.json', result());
    const template = await writeCandidate(fixture.directory, 'template.json', { isTemplate: true, protocolVersion: 'agentflow.v1' });
    const selected = await extractCandidate({ ...target, filePaths: [template, valid] });
    assert.equal(selected.ok, true);
    if (selected.ok) assert.deepEqual(selected.ignoredTemplatePaths, [template]);
    const malformed = path.join(fixture.directory, 'broken.json');
    await writeFile(malformed, '{', 'utf8');
    const blocked = await extractCandidate({ ...target, filePaths: [valid, malformed] });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.reason, 'candidate_json_invalid');
    const typedExample = await writeCandidate(fixture.directory, 'typed-example.json', { type: 'example', stepId: 'S001', runId: 'R001' });
    const unsupported = await extractCandidate({ ...target, filePaths: [typedExample] });
    assert.equal(unsupported.ok, false);
    if (!unsupported.ok) assert.equal(unsupported.reason, 'candidate_protocol_unsupported');
  });
});

test('pauses for ambiguity, protocol/schema failures, and target mismatches deterministically', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const first = await writeCandidate(fixture.directory, 'a.json', result());
    const second = await writeCandidate(fixture.directory, 'z.json', result());
    await assertReason([second, first], 'candidate_ambiguous');
    await assertReason([first, second], 'candidate_ambiguous');
    const wrongRun = await writeCandidate(fixture.directory, 'wrong-run.json', result({ runId: 'R002' }));
    await assertReason([first, wrongRun], 'candidate_run_mismatch');
    const wrongStep = await writeCandidate(fixture.directory, 'wrong-step.json', result({ stepId: 'S002' }));
    await assertReason([wrongStep], 'candidate_step_mismatch');
    const schema = await writeCandidate(fixture.directory, 'schema.json', { ...result(), summary: '' });
    await assertReason([schema], 'candidate_schema_invalid');
    const unknown = await writeCandidate(fixture.directory, 'unknown.json', { protocolVersion: 'other', stepId: 'S001', runId: 'R001' });
    await assertReason([unknown], 'candidate_protocol_unsupported');
    const noCandidate = await writeCandidate(fixture.directory, 'only-template.json', { placeholder: true });
    await assertReason([noCandidate], 'candidate_not_found');

    async function assertReason(filePaths: string[], reason: string): Promise<void> {
      const outcome = await extractCandidate({ ...target, filePaths });
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.reason, reason);
    }
  });
});

test('CLI pauses before extraction when the Step is missing or its currentRunId is missing, empty, or invalid', async () => {
  await withTemporaryDirectory(async (fixture) => {
    assert.equal((await runCli({ args: ['init'], cwd: fixture.directory, env: fixture.environment })).exitCode, 0);
    const candidate = await writeCandidate(fixture.directory, 'valid.json', result());
    const missingStep = await runCli({ args: ['import-candidate', 'S999', candidate], cwd: fixture.directory, env: fixture.environment });
    assert.equal(missingStep.exitCode, 1);
    assert.match(missingStep.stderr, /Step S999 not found/);
    await assert.rejects(readFile(path.join(fixture.agentDirectory, 'steps', 'S999', 'state.json')));

    assert.equal((await runCli({ args: ['plan', 'current run guard'], cwd: fixture.directory, env: fixture.environment })).exitCode, 0);
    const statePath = path.join(fixture.agentDirectory, 'steps', 'S001', 'state.json');
    const original = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>;
    for (const currentRunId of [undefined, '', 'invalid']) {
      const state = { ...original };
      if (currentRunId === undefined) delete state.currentRunId;
      else state.currentRunId = currentRunId;
      await writeFile(statePath, JSON.stringify(state), 'utf8');
      const before = await readFile(statePath, 'utf8');
      const paused = await runCli({ args: ['import-candidate', 'S001', candidate], cwd: fixture.directory, env: fixture.environment });
      assert.equal(paused.exitCode, 1);
      assert.match(paused.stderr, /current_run_not_found/);
      assert.equal(await readFile(statePath, 'utf8'), before);
      await assert.rejects(readFile(path.join(fixture.agentDirectory, 'steps', 'S001', 'runs', 'R001', 'execution-result.json')));
    }
  });
});

test('CLI imports only the selected candidate and writes nothing when extraction pauses', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const init = await runCli({ args: ['init'], cwd: fixture.directory, env: fixture.environment });
    assert.equal(init.exitCode, 0, init.stderr);
    const plan = await runCli({ args: ['plan', 'candidate extractor test'], cwd: fixture.directory, env: fixture.environment });
    assert.equal(plan.exitCode, 0, plan.stderr);
    const approved = await runCli({ args: ['approve', 'S001'], cwd: fixture.directory, env: fixture.environment });
    assert.equal(approved.exitCode, 0, approved.stderr);
    const exported = await runCli({ args: ['export-task', 'S001'], cwd: fixture.directory, env: fixture.environment });
    assert.equal(exported.exitCode, 0, exported.stderr);
    const valid = await writeCandidate(fixture.directory, 'valid.json', result());
    const imported = await runCli({ args: ['import-candidate', 'S001', valid], cwd: fixture.directory, env: fixture.environment });
    assert.equal(imported.exitCode, 0, imported.stderr);
    const executionPath = path.join(fixture.agentDirectory, 'steps', 'S001', 'runs', 'R001', 'execution-result.json');
    await readFile(executionPath, 'utf8');

    const statePath = path.join(fixture.agentDirectory, 'steps', 'S001', 'state.json');
    const stateBefore = await readFile(statePath, 'utf8');
    const wrongRun = await writeCandidate(fixture.directory, 'wrong-run.json', result({ runId: 'R002' }));
    const paused = await runCli({ args: ['import-candidate', 'S001', valid, wrongRun], cwd: fixture.directory, env: fixture.environment });
    assert.equal(paused.exitCode, 1);
    assert.match(paused.stderr, /candidate_run_mismatch/);
    assert.equal(await readFile(statePath, 'utf8'), stateBefore);
  });
});

function result(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { protocolVersion: 'agentflow.v1', stepId: 'S001', runId: 'R001', status: 'completed', summary: 'done', filesChanged: [], tests: [], deviations: [], blockers: [], remainingRisks: [], suggestedNextAction: 'review', createdAt: '2026-07-29T00:00:00.000Z', ...overrides };
}

async function writeCandidate(directory: string, name: string, value: unknown, prefix = ''): Promise<string> {
  const file = path.join(directory, name);
  await writeFile(file, `${prefix}${JSON.stringify(value)}`, 'utf8');
  return file;
}
