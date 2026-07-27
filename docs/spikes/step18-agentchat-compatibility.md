# Step18 AgentChat compatibility spike

This is an isolated diagnostic runner, not an AgentFlow provider or run. It never reads `.agent` content, project files for a prompt, or a user Chrome profile.

Run from the Step18 worktree with the external AgentChat checkout explicitly configured:

```powershell
$env:AGENTCHAT_ROOT = '<AGENTCHAT_ROOT>'
$env:AGENTCHAT_ENV_FILE = '<AGENTCHAT_ROOT>/.env'
$env:AGENTCHAT_PROVIDER = 'Gemini'
node scripts/spikes/step18-agentchat-compat.mjs
```

It writes immutable, timestamped JSON receipts below `artifacts/spikes/step18-agentchat-compat/`. The primary discovery path is the explicit Node entry `<AGENTCHAT_ROOT>/skills/AgentChat-OneWeb/index.js`; global `agentchat`/`agent-chat` lookup is diagnostic only. The runner invokes the entry through `process.execPath`, preserves raw stdout/stderr and exit status, and records the external AgentChat commit without recording `.env` contents.

Chrome, when present, is launched with a newly-created system-temporary `--user-data-dir`, a newly allocated CDP port, and `about:blank`. The runner records the Chrome PID, checks `/json/version`, terminates only that recorded process tree, verifies the CDP port is unavailable afterwards, and deletes the temporary profile.

The prepared smoke argument array is `index.js`, `--only=<provider>`, `--no-download-images`, and the synthetic prompt. It is deliberately not run before a user finishes the dedicated-browser login.

## 2026-07-27 result

Run `step18-2026-07-27T12-18-26-870Z-20032` found neither `agentchat` nor `agent-chat`. Consequently, `--help`, `--version`, `doctor`, and both smoke invocations were not executed; the two smoke receipts preserve the synthetic prompts and record the reason in stderr. No unsupported AgentChat arguments were guessed.

Chrome `147.0.7727.56` was found under `<USERPROFILE>\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe`. It successfully exposed its isolated CDP endpoint on the recorded temporary port. The recorded Chrome PID ended, the port was no longer listening, and its temporary `user-data-dir` was removed. The runner timeout self-test triggered at 100 ms and exited with code `1` after `taskkill /PID <recorded-pid> /T /F`.

The compatibility result is **Inconclusive**: the Windows Chrome/CDP and runner-cleanup portions work, but the missing AgentChat CLI prevents evidence about AgentChat `doctor`, CDP invocation syntax, output boundaries, and normal/failed smoke exit codes.

## External-entry preparation (2026-07-27)

The external AgentChat checkout is pinned to `ea21cb359da0283b95f6ae56d3c1aee89ad7c819`; its OneWeb entry exists at `skills/AgentChat-OneWeb/index.js`. Root and OneWeb Node dependencies were installed with their lockfiles. The external `.env` is ignored by the upstream repository and configures Chrome `147.0.7727.56`, CDP port `9223`, an empty proxy value, and the dedicated profile outside AgentFlow.

Receipt run `step18-2026-07-27T12-32-21-088Z-5704` confirmed the entry executes. `--doctor` exited `1` with `Chrome CDP is NOT reachable` before the managed browser started. `--help` is not supported by this entry: it emitted an unknown-flag warning and exceeded the 30-second diagnostic timeout. No prompt was sent.

The upstream `start-chrome.ps1 -FirstLogin` then opened a managed Chrome using `<AGENTCHAT_RUNTIME>/chrome-profile`; `http://127.0.0.1:9223/json/version` returned HTTP 200. Keep this browser and profile intact. The Spike is at the manual-login gate.

## Logged-in smoke result (2026-07-27)

Receipt run `step18-2026-07-27T12-41-00-351Z-10396` used the already-running, dedicated CDP browser and the fixed Gemini-only argument array. Doctor succeeded with exit `0` and reported CDP reachable. Smoke 1 exited `9`: AgentChat attempted only Gemini, but its response selector did not match and the provider budget expired. Smoke 2 exited `0` and returned the exact expected body and `RUN_ID=SMOKE_2` on stdout. Its diagnostics and structured `AGENTCHAT_RUN` receipt were on stderr. Therefore the interaction was not reproducible across two otherwise equivalent runs.

The original `--timeout=100` was interpreted by AgentChat as 100 seconds, so the runner's safety limit ended that attempt and it is not used as timeout evidence. The permitted lower retry is recorded in `step18-2026-07-27T12-45-33-520Z-3716`: `--timeout=1` was interpreted as one second, exited `10` after about 1.9 seconds, emitted `total_timeout`, and wrote an `AGENTCHAT_RUN` receipt. The runner itself did not time out.

After testing, `start-chrome.ps1 -Stop` stopped only managed PID `19612`; CDP port `9223` was released, no AgentChat Node process remained, and the dedicated profile was intentionally preserved. The resulting classification is **Compatible with constraints**: the explicit Windows/CDP/Gemini path works, but Gemini response extraction was unstable (one failure, one success), and timeout values below 100 are interpreted in seconds rather than literal milliseconds.

## ChatGPT supplemental result (2026-07-27)

Receipt run `step18-2026-07-27T12-56-34-072Z-11876` is explicitly marked `providerUnderTest: ChatGPT`. With the same dedicated Chrome profile and `--only=ChatGPT`, both synthetic smoke calls exited `0`, returned their exact body and distinct RUN_ID on stdout, and placed diagnostics plus the `AGENTCHAT_RUN` receipt on stderr. Both receipts report `provider_used: ChatGPT`, one lower-case `chatgpt` entry in `providers_tried`, and no ANSI control characters. The two calls completed in about 38 seconds and reused a single ChatGPT tab; no AgentChat Node process remained afterwards.

For this AgentChat version, `--timeout=180` is explicitly interpreted as 180 seconds (`180000ms`), which should be accounted for by a future provider wrapper. ChatGPT is a **Preferred provider candidate** based on this two-run supplement. This is a compatibility observation only; it does not alter AgentFlow's Provider implementation or default configuration.

## Final Step18 conclusion

AgentChat's real entry is `node <AGENTCHAT_ROOT>/skills/AgentChat-OneWeb/index.js`, not a globally installed `agentchat` command. The tested upstream revision is `ea21cb359da0283b95f6ae56d3c1aee89ad7c819`.

The final classification is **AgentChat compatibility: Compatible with constraints**. Gemini doctor succeeded, but one Gemini smoke failed due to response-selector timeout while a second succeeded, showing a first-run or page-state constraint. ChatGPT succeeded twice: `CHATGPT_SMOKE_1` and `CHATGPT_SMOKE_2` both exited `0` with `provider_used: ChatGPT`; bodies were emitted on stdout and diagnostics plus `AGENTCHAT_RUN` receipts on stderr. ChatGPT is therefore the **Preferred provider candidate** for a future AgentFlow web-provider implementation.

Timeout values are interpreted in **seconds**, not milliseconds: `--timeout=1` produced a real AgentChat total timeout, while `--timeout=100` meant 100 seconds. Constraints remain: web DOM selectors can change, a dedicated persistent Chrome profile plus manual login is required, Gemini response extraction was unstable, and AgentFlow still has no formal Web Provider. This Spike does not add or configure one.

**Step18: Completed.** The repository stores only the sanitized receipt summary in `docs/spikes/receipts/`; raw receipts remain local under ignored `artifacts/` because they can contain machine-specific paths or browser diagnostics.
