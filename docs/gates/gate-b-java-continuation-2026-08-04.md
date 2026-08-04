# Gate B: Java Local Continuation Pilot

**Status:** Completed (2026-08-05).

## Scope and isolation

- Java baseline: `F:\study_project` commit `361238d`.
- Runs were made only in `F:\web-agent\study-project-gate-b` and `F:\web-agent\study-project-gate-b-retry`.
- The original Java worktree and its untracked `Thread Group - light flow.jmx` file were not changed.
- Planned task: documentation-only `docs/agentflow-gate-b.md`; Java source, Maven configuration, dependencies, and infrastructure were out of scope.

## Evidence collected

1. The first Gate B preparation used an outdated main-worktree compiled artifact. Its approval state correctly lacked the Step22 hash binding, so Step26 paused with `task_approval_missing`. This was a test-harness artifact mismatch, not an Action Engine bypass.
2. The clean retry used the verified Step26 build. Direct Node spawning of `codex` returned `spawn EPERM`; a controlled `cmd.exe /d /s /c codex --version` wrapper was confirmed to work.
3. The wrapper reached a real, explicitly confirmed `codex --sandbox workspace-write --ask-for-approval never exec` session. It then failed before task execution because installed Codex CLI `0.143.0` cannot use the configured `gpt-5.6-terra` model. The service returned HTTP 400 requiring a newer CLI.

## What passed

- Step25 Action Engine: committed as `483b3e4`, merged as `fea4ba1`.
- Step26 Codex continuation: committed as `8b88db7`, merged as `d8293e5`.
- Step26 verification: `npm run typecheck`, `npm test` (38 passing), build, and `codex-flow --help`.
- Gate B protected the approval hash, explicit workspace-write confirmation, high-impact event record, and pause behavior.

## Resolved external blocker

The user authorized `codex update`; the CLI upgraded from `0.143.0` to `0.146.0` and remained logged in. The compatibility failure is resolved.

## Real success-path result

The clean retry completed its explicitly confirmed local continuation:

`Codex → unique ExecutionResult import → Maven test → Maven verify → Git evidence → Web Review Prompt`

- Codex completed with exit code 0 and changed only `docs/agentflow-gate-b.md`.
- `mvn test` passed in 19.5 seconds and `mvn verify` passed in 46.6 seconds.
- `git-check` completed without sensitive-file warnings; the pre-existing AgentFlow control-state baseline remains intentionally mixed and therefore cannot authorize a checkpoint.
- `web-review-request.md` was generated. No review verdict, checkpoint, commit, push, or merge was automated.

## Remaining Gate B cases

The user explicitly authorized a synthetic `changes_required` verdict, which created Fix Run `R002`. Its first Codex result was deliberately retained as a safe pause because the local 50,000-character output cap truncated the receipt. A second run with a larger local cap produced one complete receipt whose status was `failed`: Codex incorrectly attempted `npm run build` despite the Fix TaskPacket retaining `maven.standard`, then also recorded successful `mvn test`.

AgentFlow imported the failed receipt and transitioned the Step to `BLOCKED`; it did not run verify, Git evidence, review prompt, checkpoint, or commit. A subsequent `resume S001` returned `Paused: manual_gate:blocked` and appended no new executor event, proving that completed high-impact attempts were not replayed.

Candidate ambiguity is now covered in the isolated Java worktree: two valid `ExecutionResult` candidates both matched `S001/R002`; `import-candidate` paused with `candidate_ambiguous`, listed both sources, and the SHA-256 of `state.json` was unchanged before and after.

## Completion

The intentional interruption case used a separate isolated Java worktree. After the confirmed Codex action wrote its high-impact `started` event, only that new process tree was terminated. `resume S001` returned `Paused: A high-impact attempt started without a terminal event.` and did not append a new executor event.

Gate B is complete: the real success path, candidate ambiguity, failed-receipt pause, bounded Fix Run, duplicate resume, and interrupted high-impact recovery have all been observed. No Java fixture commit, push, or merge was performed.
