# Step23：Git 增量证据与受控 Checkpoint

**Status:** In progress  
**Owner branch:** `codex/step23-git-evidence`  
**Depends on:** Step17 isolated Git fixtures, Step21 transition boundary, Step22 approved TaskPacket binding

## 目标

把“当前工作区有什么改动”升级为可复核的、相对于一次执行开始前 Git 基线的证据。Reviewer、Checkpoint 和人工提交必须能区分用户原有改动与当前 Step 产生的增量；Checkpoint 只能建议暂存该增量，绝不执行 `git add`、commit、push 或 merge。

现有 `git-check` 只采集调用时的工作区快照：它遗漏 untracked 文件正文，且无法识别调用前已经存在的 dirty worktree。本 Step 保留其兼容入口，但以版本化基线和 scoped delta 替换“当前 diff 即本 Step 改动”的假设。

## 范围

- 在 Run 开始执行前（最迟在首次会影响工作区的执行动作前）采集并持久化 Git baseline。
- 在 `git-check` 期间采集当前快照，并基于 baseline 计算本 Step 的 delta。
- 将 delta 作为 Reviewer/Checkpoint 使用的唯一变更集合；既有变更保留为 baseline evidence，不混入建议暂存文件。
- 对 untracked UTF-8 文本文件生成受长度限制的 synthetic diff；二进制或无法安全判定的内容仅记录摘要，不写正文。
- 将基线分类为 `clean`、`mixed-approved`、`mixed-unapproved`；未批准混杂基线必须阻止 Checkpoint。
- 将 Checkpoint 的人工建议从宽泛的 `git add .` 改为确定、逐文件的 `git add -- <path...>`；若没有可安全暂存的 delta，不能生成可执行暂存建议。
- 通过临时 Git fixture 覆盖 clean、mixed-approved、mixed-unapproved、untracked 文本、敏感路径与 Windows 路径场景。

## 明确不做

- 不自动运行 `git add`、commit、push、merge、stash、clean、reset，或修改 Git 历史。
- 不自动批准 mixed baseline；批准来源必须由人工命令/显式状态记录提供。
- 不实现完整的内容级 secret scanner，也不把疑似敏感内容降级为普通 warning。
- 不处理 submodule、LFS、rename 的内容级复原或大型二进制 diff；这些是保守阻断/摘要边界。
- 不实现 Step24 的事件日志、恢复或 Action Engine。

## 术语与数据模型

所有路径均为以仓库根目录为基准、使用 `/` 分隔的 Git 路径；不可绝对化，不能包含 `..`。所有 hash 均使用 `sha256:<lowercase-hex>`。文件内容不进入 hash 以外的字段，除非它是通过下述文本白名单生成的 synthetic diff。

```ts
type GitBaselineMode = 'clean' | 'mixed-approved' | 'mixed-unapproved';

type GitFileSnapshot = {
  path: string;
  status: 'tracked-modified' | 'tracked-deleted' | 'untracked' | 'renamed' | 'binary-or-unknown';
  contentHash?: string;
  sizeBytes?: number;
  isSensitive: boolean;
};

type GitBaseline = {
  version: 1;
  capturedAt: string;
  repositoryRoot: string; // evidence only; never used as an execution target
  head: string;
  branch: string | undefined;
  mode: GitBaselineMode;
  statusHash: string;
  trackedPatchHash: string;
  untrackedManifestHash: string;
  files: GitFileSnapshot[];
  approval?: { approvedAt: string; approvedBy: 'human'; note?: string };
};

type ScopedGitDelta = {
  version: 1;
  baselineHead: string;
  comparedAt: string;
  files: Array<{
    path: string;
    change: 'added' | 'modified' | 'deleted' | 'renamed' | 'unknown';
    source: 'tracked-diff' | 'untracked-synthetic' | 'metadata-only';
    safeToStage: boolean;
    contentIncluded: boolean;
    reason?: string;
  }>;
  patchPath?: string;
  blockedReasons: string[];
  warnings: string[];
};
```

Suggested artifacts remain inside the active run directory:

```text
.agent/steps/<stepId>/runs/<runId>/git-baseline.json
.agent/steps/<stepId>/runs/<runId>/git.json
.agent/steps/<stepId>/runs/<runId>/git-delta.json
.agent/steps/<stepId>/runs/<runId>/git-delta.patch
```

`git.json` may retain the legacy summary fields for compatibility, but it must reference `baselinePath`, `deltaPath`, `baselineMode`, `scopedChangedFiles`, `blockedReasons`, and `warnings`. Checkpoint reads `git-delta.json` when present; it must not fall back to all `changedFiles` if a baseline exists.

## Baseline and delta rules

1. Capture `HEAD`, branch/detached state, porcelain-v2 status (with NUL-safe parsing), staged/unstaged tracked patch hashes, and an untracked manifest before execution begins. Capture once per run; a later capture cannot silently replace it.
2. A clean baseline has no staged, unstaged, or untracked files. Any other baseline is mixed. Mixed baselines are `mixed-unapproved` until an explicit human approval is recorded; approval converts only that unchanged baseline to `mixed-approved`.
3. Before producing a delta, verify the recorded baseline still identifies the same repository and that its stored baseline artifacts are internally consistent. Baseline/HEAD drift, unreadable artifacts, or a changed approved baseline is a blocking reason; never infer approval from a matching branch name.
4. The delta is the difference between the current snapshot and the baseline snapshot, not the complete `git diff HEAD`. Pre-existing files are excluded even if they remain dirty. A file that was already dirty and changed again is `unknown` unless a reliable content-level comparison to the stored baseline is available; it is not safe to stage automatically.
5. A newly untracked regular UTF-8 text file may be represented by a synthetic `diff --git` addition only when it is non-sensitive and below the configured size/output limits. It must use a `new file mode` header and `/dev/null` origin. Do not run `git add -N` merely to obtain a diff.
6. Binary, undecodable, oversized, sensitive, special, renamed-with-ambiguous-path, or submodule entries are metadata-only. Their content is omitted, `safeToStage` is false, and Checkpoint is blocked where policy requires.
7. Sensitive-path detection uses the existing sensitive-path policy at minimum. A sensitive path or suspicious encoding/content classification is a blocking condition; evidence may include path and reason only.
8. All Git invocations use argument arrays and `--` before paths. Status parsing and path persistence must support spaces, tabs, quotes, Unicode, and Windows separators without shell interpolation.

## Checkpoint contract

Checkpoint remains a report plus human instructions. It is `ready` only when existing verification/review gates pass, repository evidence is valid, `baselineMode` is `clean` or `mixed-approved`, no delta blocker/sensitive path exists, and at least one `safeToStage` scoped file exists.

For a ready checkpoint, `checkpoint-summary.md` includes:

- baseline HEAD, mode, approval information, and whether the current HEAD drifted;
- scoped files that may be staged, separately from pre-existing baseline files;
- files omitted from patch content and the reason;
- an exact human command of the form `git add -- "path one" "src/path-two.ts"` (or a safe platform-specific representation generated from argument data);
- an explicit statement that the command is only a suggestion and commit/push/merge remain human actions.

`mixed-unapproved`, missing/invalid baseline, baseline drift, sensitive path, ambiguous file attribution, or no safe scoped files results in `blocked`. It must never emit `git add .` or a command that includes a baseline-only file.

## Required tests and acceptance evidence

The implementation is accepted only after `npm run build`, `npm run typecheck`, and `npm test` pass, including deterministic temporary-repository tests for:

1. clean baseline + tracked modification: delta and exact staging suggestion contain only that file;
2. clean baseline + untracked text file: Reviewer evidence contains safe synthetic addition text;
3. clean baseline + untracked binary/oversized file: content is omitted and Checkpoint is blocked or has no staging suggestion;
4. mixed-unapproved baseline: `git-check` records it and Checkpoint blocks without a staging command;
5. mixed-approved baseline + a new Step file: the baseline file is excluded and only the new Step file is suggested;
6. sensitive path in baseline or delta: no file content enters patch and Checkpoint blocks;
7. changed approved-baseline artifact or HEAD/repository identity drift: the result is blocked rather than silently recomputed;
8. paths containing spaces, quotes, Unicode, and Windows-style separators: evidence remains correctly attributed and no shell-string command is used;
9. legacy `git.json` without Step23 baseline: behavior is explicit and conservative (warning/blocked), never treated as a scoped clean baseline.

The final Step record must link to the commands, test count/results, implementation commit, generated fixture evidence (non-sensitive), and any intentionally deferred rename/submodule/LFS limitation.

## Human gates

- A mixed baseline can become `mixed-approved` only through an explicit human action that records its approval against the captured baseline hashes.
- Human review is required before staging; AgentFlow only prints the precise suggestion.
- Commit, push, and merge are always human actions.
- Any sensitive or uncertain attribution result stops at a blocked checkpoint; it is not auto-approved or silently omitted from the decision.

## Handoff to Gate A

After Step23 is complete, Gate A uses a clean small Java repository and records a human-driven success path plus one failure/Fix path. Gate A is not part of this implementation and must not begin automatically from Step23.
