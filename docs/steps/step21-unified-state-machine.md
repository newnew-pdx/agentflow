# Step21: Unified State Machine

`StepState.status` is the sole persisted workflow authority. Runs are immutable
artifact directories; `StepState.currentRunId` identifies the only run permitted
to advance a step. There is no independent `RunStatus` in the existing model.

`transitionStep()` reloads state, checks that the requested run is current and
exists, checks the expected status/revision and a local transition table, then
atomically replaces `state.json`. Unknown, terminal, BLOCKED, stale, and
unlisted edges are rejected. Same-status transitions are not defined.

| Event | From | To |
| --- | --- | --- |
| approved | DRAFT | APPROVED |
| exported | APPROVED | EXPORTED |
| execution_imported | EXPORTED, FIX_EXPORTED | RESULT_IMPORTED |
| execution_failed | EXPORTED, FIX_EXPORTED | BLOCKED |
| verification_passed | RESULT_IMPORTED | VERIFIED |
| verification_failed | RESULT_IMPORTED | BLOCKED |
| review_approved | VERIFIED | REVIEW_APPROVED |
| review_changes_required | VERIFIED | CHANGES_REQUIRED |
| review_replan_required | VERIFIED | REPLAN_REQUIRED |
| review_rejected | VERIFIED | REVIEW_REJECTED |
| fix_approved | FIX_DRAFT | FIX_APPROVED |
| fix_exported | FIX_APPROVED | FIX_EXPORTED |
| checkpoint_ready | REVIEW_APPROVED | CHECKPOINT_READY |
| checkpoint_blocked | REVIEW_APPROVED | CHECKPOINT_BLOCKED |
| completed | CHECKPOINT_READY | COMPLETED |

`COMPLETED`, `BLOCKED`, and unlisted states have no outgoing ordinary edges.
The error codes are `step_not_found`, `current_run_not_found`, `run_not_found`,
`stale_run_rejected`, `state_unknown`, `state_conflict`,
`transition_not_allowed`, `state_write_failed`, and `transition_audit_failed`.

The approval, export, execution-result import, verification, review import, and
checkpoint paths use the shared transition service. `executorRun` and `gitCheck`
are the only metadata fields writable through `updateCurrentRunMetadata()`;
that API reloads state, requires the caller's revision and current run, and
rejects patches containing protected identifiers, status, revision, or audit
fields. This prevents a stale executor/git snapshot from replacing a newer state.

The bounded `transitionAudit` array (50 records) lives in `state.json`, so each
transition's state and audit are persisted by the same temporary-file/rename
replacement. It records step/run, event, from/to status, outcome, reason code,
and timestamp. It is diagnostic only: AgentFlow neither replays audit records
nor reconstructs state from them. If the combined write fails the transition is
reported as failed. This is an atomic single-file boundary, not a multi-file or
database transaction; run artifacts written before a transition remain subject
to normal filesystem failure semantics.
