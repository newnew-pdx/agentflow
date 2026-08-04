# Step25: Structured Action Engine

**Status:** Completed (2026-08-04)

## Objective

Turn the advisory, text-oriented `next-action` result into one structured Action decision that can be safely executed, paused, and resumed from Step24 workflow events.

## Intended behavior

- `advance <stepId>` performs at most one safe local Action.
- `flow <stepId>` continues through safe Actions only, then stops at the first human gate or configured limit.
- `resume <stepId>` first consults conservative workflow-event recovery; it never silently replays an uncertain high-impact attempt.
- Every non-executable decision contains a stable, human-readable `pauseReason`.
- Commit, push, merge, workspace-write confirmation, candidate ambiguity, and uncertain high-impact actions remain pauses, never automatic Actions.

## Scope

- Define the Action model: kind, risk, step/run identity, confirmation requirement, and pause reason.
- Translate existing workflow state and `next-action` rules into structured decisions.
- Add bounded `advance`, `flow`, and `resume` command behavior without recursive CLI invocation.
- Bound looping by maximum action count and repeated-decision detection.
- Cover decisions and stop conditions with isolated fake/stub tests.

## Out of scope

- Automatic approval, workspace-write confirmation, commit, push, or merge.
- Web Provider integration.
- Unbounded Fix/Replan automation.
- Replaying external processes after an uncertain attempt.

## Verification record

- `npm test`: 37 passing tests.
- `npm run typecheck`: passed.
- `npm run build` and compiled CLI help: passed; `advance`, `flow`, and `resume` are registered.
- Unfinished high-impact events, external execution/review, and checkpoint/commit states return explicit pauses and are not dispatched.
- Implementation commit: pending; merge commit: pending.

## Known constraints

Step25 builds on Step24's append-only event log; it does not replace the state machine or introduce event sourcing. A completed Action may be observed during recovery, while an unfinished high-impact Action remains explicitly uncertain until a human resolves it.
