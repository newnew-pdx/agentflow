# Step20: Acceptance Command Policy

TaskPacket now selects a local profile with `acceptanceProfile`, for example `node.standard`; it cannot define an executable command, arguments, working directory, environment, shell, or timeout.

The built-in trusted policy contains:

| Profile | Checks (fixed order) |
| --- | --- |
| `node.standard` | `node.build` (`npm run build`), `node.typecheck` (`npm run typecheck`), `node.test` (`npm test`) |
| `maven.standard` | `maven.test` (`mvn test`), `maven.verify` (`mvn verify`) |

All checks run at the verified project root with `shell: false`. On Windows, npm/Maven `.cmd` wrappers are started through a local `cmd.exe /d /s /c` adapter constructed only from fixed Policy values; TaskPacket text cannot influence its quoting or command text. Timeouts are policy-owned and bounded at ten minutes (Node checks: two minutes each; Maven test: three minutes; Maven verify: five minutes). A Windows timeout requests `taskkill /pid <runner pid> /T /F` and also kills the direct child, then records `timedOut` and the termination request in the audit. This is best-effort process-tree cleanup, not a general process sandbox.

`node.standard` is written only by trusted TaskPacket generation. `verify` never guesses it from project files and rejects a historical `acceptanceCommands` field before starting a process with `legacy_acceptance_commands_rejected`. Missing profiles, unknown profiles, invalid policy, and invalid working directories also block safely. Failed or timed-out checks stop later checks and leave the Step `BLOCKED`.

This removes direct TaskPacket/Web AI control of the acceptance command line. It is not a sandbox for code in the target repository: `npm`, Maven, wrappers, build scripts, plugins, and tests remain target-project code and can execute according to their own behavior.
