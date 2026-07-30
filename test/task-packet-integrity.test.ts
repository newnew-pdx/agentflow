import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { loadCanonicalTaskPacket } from '../src/task/task-packet-integrity.js';
import { withTemporaryDirectory } from './helpers/fixtures.js';

const packet = { protocolVersion: 'agentflow.v1', stepId: 'S001', runId: 'R001', goal: 'Ship integrity', scope: ['src'], outOfScope: [], contextFiles: [], constraints: [], requiresApproval: true, createdAt: '2026-01-01T00:00:00.000Z' };

test('canonical TaskPacket hash ignores whitespace, BOM, and object key order', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const first = path.join(fixture.directory, 'one.json'); const second = path.join(fixture.directory, 'two.json');
    await writeFile(first, JSON.stringify(packet, null, 2), 'utf8');
    await writeFile(second, `\ufeff{\r\n  "scope": ["src"], "goal": "Ship integrity", "protocolVersion": "agentflow.v1", "stepId": "S001", "runId": "R001", "outOfScope": [], "contextFiles": [], "constraints": [], "requiresApproval": true, "createdAt": "2026-01-01T00:00:00.000Z"\r\n}`, 'utf8');
    const [left, right] = await Promise.all([loadCanonicalTaskPacket(first), loadCanonicalTaskPacket(second)]);
    assert.equal(left.hash, right.hash);
    assert.match(left.hash, /^sha256:[0-9a-f]{64}$/);
  });
});

test('canonical TaskPacket hash changes for semantic, array, and type changes', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const write = async (name: string, value: unknown) => { const target = path.join(fixture.directory, name); await writeFile(target, JSON.stringify(value), 'utf8'); return loadCanonicalTaskPacket(target); };
    const base = await write('base.json', packet);
    assert.notEqual(base.hash, (await write('goal.json', { ...packet, goal: 'Different goal' })).hash);
    assert.notEqual(base.hash, (await write('array.json', { ...packet, scope: ['a', 'src'] })).hash);
    assert.notEqual(base.hash, (await write('type.json', { ...packet, background: '1' })).hash);
  });
});

test('canonical loader rejects malformed and schema-invalid packets', async () => {
  await withTemporaryDirectory(async (fixture) => {
    const malformed = path.join(fixture.directory, 'bad.json'); const invalid = path.join(fixture.directory, 'invalid.json');
    await mkdir(path.join(fixture.directory, 'unused'));
    await writeFile(malformed, '{', 'utf8'); await writeFile(invalid, JSON.stringify({ ...packet, scope: [] }), 'utf8');
    await assert.rejects(loadCanonicalTaskPacket(malformed), { name: 'TaskApprovalError' });
    await assert.rejects(loadCanonicalTaskPacket(invalid), { name: 'TaskApprovalError' });
  });
});
