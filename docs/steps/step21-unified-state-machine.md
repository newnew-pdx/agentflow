# Step21: Unified State Machine

`StepState.status` is the sole persisted workflow authority. Runs are immutable
artifact directories; `StepState.currentRunId` identifies the only run permitted
to advance a step. There is no independent `RunStatus` in the existing model.

`transitionStep()` reloads state, checks that the requested run is current and
exists, checks the expected status and a local transition table, then atomically
replaces `state.json`. Unknown, terminal, BLOCKED, stale, and unlisted edges are
rejected. Same-status transitions are not defined.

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
`transition_not_allowed`, and `state_write_failed`.

The approval, export, execution-result import, verification, review import, and
checkpoint paths now use the shared transition service. State files are written
through a temporary file followed by rename. This is not event sourcing and does
not migrate or repair historical runs.
