# Step24: Workflow events and conservative recovery

Each run now has an append-only `workflow-events.jsonl` recording versioned action attempts. An attempt records a UUID, action, impact (`safe` or `high`), input hash, timestamp, and terminal output or failure data.

`run-executor` records every execution attempt before calling its executor. A workspace-write Codex run is high impact; if its process dies before a terminal event, recovery returns `pause_uncertain`. Dry-run and other safe attempts may retry. Completed attempts return `already_finished`; malformed event logs return `pause_corrupt`.

This is not event sourcing and does not rebuild state. It does not replay external processes, auto-confirm uncertain actions, or introduce Step25's Action Engine.
