# Gate A: Java Microservice Pilot (2026-08-04)

**Status:** Passed after Step23 follow-up (2026-08-04).

## Environment

- Target repository: isolated worktree from `F:\study_project` at `361238d`.
- Gate branch: `codex/agentflow-gate-a`.
- Target repository's original worktree was not modified; its pre-existing untracked JMeter file was excluded from this pilot.
- Java: 21.0.7; Maven: 3.9.13.

## Successful clean-baseline path

`S001/R001` recorded a documentation-only change. AgentFlow captured a clean Git baseline, approved and exported the TaskPacket, imported the dry-run execution receipt, then ran `mvn test` and `mvn verify` through `maven.standard` (2/2 passed). Scoped Git evidence contained only `docs/agentflow-gate-a.md`; the manual review was approved and Checkpoint generated the exact command `git add -- "docs/agentflow-gate-a.md"`.

The human commit was created as `c22f8d12ad8c57932327379ce0230864a16b8127` (`S001: record AgentFlow Gate A verification evidence`). No AgentFlow state or source artifact was committed.

## Fix path and blocking result

`S002/R001` reached `CHANGES_REQUIRED`; `create-fix` created `R002`. The Fix TaskPacket had a distinct approval hash and could not reuse the original approval. Its inherited documentation file formed a `mixed-approved` baseline after explicit human confirmation. `R002` then passed Maven verification and received an approved review.

Checkpoint correctly blocked instead of suggesting a broad staging command: the only changed file was already present in the approved baseline, so it was not safely attributable to the Fix Run. The generated report stated `No safely attributable Step files are available for staging.`

## Gate decision

Gate A does not pass yet. The clean path proves the candidate, command-policy, state, task-hash, Git-baseline, review and precise-checkpoint chain. The Fix path proves reapproval and conservative blocking, but cannot complete when a Fix modifies a file already dirty at the approved baseline.

## Required Step23 follow-up

Define and implement an explicit human-approved handoff for a mixed baseline before a Fix Run, or preserve a per-file baseline snapshot that supports auditable attribution without staging unrelated pre-existing content. The solution must retain the rule that AgentFlow never suggests `git add .` and must include a temporary-Git regression test for the completed Fix case.

## Follow-up implementation

The Step23 follow-up accepts a changed non-sensitive file as a staging target only when that exact path was present in an explicitly `mixed-approved` baseline. Evidence emits a warning that the manual staging action includes approved baseline content; unapproved baselines and sensitive paths remain blocked. Git status now uses `--untracked-files=all`, so nested untracked paths are recorded individually rather than as a directory placeholder. Regression coverage verifies the approved-baseline Fix case.

## Final Gate result

After the follow-up, `S002/R002` regenerated its Git evidence, recovered from `CHECKPOINT_BLOCKED` to `CHECKPOINT_READY`, and emitted the exact command `git add -- "docs/agentflow-gate-a-fix.md"` with the approved-baseline warning. The human commit `75abea95bac89811c88bebb09725a60ed78e3a86` completed the Fix path. Gate A therefore passes: clean baseline, scoped evidence, Maven verification, review, Fix reapproval, conservative recovery, and human-scoped commits all have recorded evidence.

## Deferred evidence

The pilot did not exercise real Codex workspace-write or crash/resume behavior; those remain Step24–26 and Gate B responsibilities.
