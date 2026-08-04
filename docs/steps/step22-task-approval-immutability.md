# Step22: Task approval immutability

## Result

Approval is bound atomically to `stepId`, `runId`, and a canonical TaskPacket hash. `APPROVED` without this binding is not authority to export, generate an execution prompt, execute, or verify.

## Canonical TaskPacket

`loadCanonicalTaskPacket()` is the sole production parser and hasher. It reads UTF-8, removes only a leading UTF-8 BOM, parses JSON, applies the current `taskPacketSchema` (including defaults), recursively sorts object keys, preserves array order and JSON primitive types, then serializes compact UTF-8 JSON. SHA-256 is `sha256:<lowercase hex>`; canonicalization version is `1`. No schema business field is excluded from the hash.

## Binding and gates

The Step21 transition that moves a task to `APPROVED` writes `taskApproval` in the same atomic state replacement: `version`, `stepId`, `runId`, `taskPacketHash`, `hashAlgorithm`, `canonicalizationVersion`, and `approvedAt`. Unknown versions, missing legacy bindings, stale runs, packet identity mismatches, and changed packet hashes are rejected.

`export-task`, `make-execute-prompt`, `run-executor`, and `verify` use the same assertion before side effects. Export retains a hash-bearing receipt in state. Executor receipts contain the actual approved hash and version. Before any acceptance command, verify requires current task hash = approval hash = execution receipt hash (and also validates the export receipt). Reapproval never makes an older execution receipt valid; a new execution is required.

The assertion returns the parsed in-memory packet snapshot, which prompt generation uses directly. No validation path validates one `task.json` and then rereads it for use.

## Error behavior and boundary

Relevant error codes include `task_packet_invalid`, `task_approval_missing`, `task_approval_stale`, `task_approval_binding_mismatch`, `task_hash_version_unsupported`, `task_packet_step_mismatch`, `task_packet_run_mismatch`, `task_export_hash_mismatch`, `task_execution_hash_missing`, `task_execution_hash_mismatch`, `stale_run_rejected`, and `state_conflict`. Integrity failures occur before an export write, executor spawn, verification receipt, state transition, or acceptance command.

The hash detects divergence between a TaskPacket and the local approval record. It is not a digital signature and does not defend against a malicious local user who can modify both files. This step adds neither signatures, multi-user approval, file locks, historical migrations, nor Step23 behavior.
