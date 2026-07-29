# Step19: Unified Candidate Extractor

`import-candidate` now uses a read-only Candidate Extractor before invoking the existing import writers:

```bash
npm run dev -- import-candidate S001 candidate-a.json candidate-b.json
```

The Step ID is explicit. The command reads that Step's `currentRunId` from its state and does not search other Steps or Runs.

For the explicitly supplied JSON files, the extractor uses a stable full-path sort and processes each file in this order: UTF-8 read, BOM removal, JSON parse, protocol family detection, explicit template detection, schema validation, `stepId` comparison, and `runId` comparison. It accepts exactly one matching candidate.

Only explicit templates (`template: true`, `isTemplate: true`, or `placeholder: true`) are excluded. Generic `type`, `kind`, and `candidateKind` fields are never used to guess a template, so unsupported protocols remain diagnostics rather than being silently excluded. A correct candidate next to a wrong-Step, wrong-Run, malformed, unknown-protocol, or schema-invalid input does not import anything.

Pause reasons are stable reason codes: `candidate_not_found`, `candidate_ambiguous`, `candidate_json_invalid`, `candidate_protocol_unsupported`, `candidate_schema_invalid`, `candidate_step_mismatch`, and `candidate_run_mismatch` (plus `candidate_read_failed` for unreadable explicit inputs). Diagnostics include the supplied source paths and expected Step/Run; mismatches also include the actual safe identifier.

The extractor does not scan directories recursively, use file timestamps, write `.agent` state, make network calls, or call an LLM. Existing import writers retain their successful ExecutionResult and ReviewResult behavior only after extraction succeeds.

If the requested Step does not exist, or its `currentRunId` is missing, empty, or invalid, `import-candidate` stops before extraction and reports `current_run_not_found` for the latter case. No Step, Run, or import artifact is created.

## Verification and status

Coverage includes BOM input, explicit templates, unsupported `type: "example"` input, ambiguity, malformed JSON, protocol and schema failures, Step/Run mismatches, missing or invalid `currentRunId`, and no-write pause paths. Final verification: `npm run build`, `npm run typecheck`, and `npm test` passed with 10/10 tests.

`Step19: Completed`
