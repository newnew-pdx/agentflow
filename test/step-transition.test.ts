import assert from 'node:assert/strict';
import test from 'node:test';
import { STEP_TRANSITIONS, type StepTransitionEvent } from '../src/workflow/step-transition.js';
import { stepStatuses } from '../src/workflow/step-state.js';

test('state machine explicitly models every persisted status', () => {
  assert.deepEqual(Object.keys(STEP_TRANSITIONS).sort(), [...stepStatuses].sort());
});

test('every declared transition has a deterministic target and unlisted edges reject', () => {
  for (const [from, events] of Object.entries(STEP_TRANSITIONS)) {
    for (const [event, to] of Object.entries(events)) {
      assert.ok(stepStatuses.includes(to!), `${from}/${event} must target a known status`);
    }
    assert.equal(events.completed, from === 'CHECKPOINT_READY' ? 'COMPLETED' : undefined);
  }
  assert.equal(STEP_TRANSITIONS.COMPLETED.approved, undefined);
  assert.equal(STEP_TRANSITIONS.BLOCKED.verification_passed, undefined);
  assert.equal(STEP_TRANSITIONS.APPROVED.review_approved, undefined);
});

test('same-status transitions are never defined', () => {
  for (const [from, events] of Object.entries(STEP_TRANSITIONS)) {
    for (const to of Object.values(events)) assert.notEqual(from, to);
  }
});
