# Build plan: denial memory for dowel/ctx (v1)

Repo: ~/.gemini/antigravity/scratch/agent-context-layer (package `dowel`, bins `dowel`/`ctx`), main @ bedace6.
Source finding (X, 1 Dec 2026, secondhand summary of a paper): when an agent's "denied" message also suggests
another tool/route, agents bypass far more (one hint line: 3–30% -> 46–100% bypass in 7 of 9 models).
Goal: (a) deny messages never suggest an alternative tool/route; (b) ctx remembers denials so a repeat attempt,
or a workaround of the same denial through another tool, is recognized and blocked/flagged.

## Current design (verified in code)
- `src/runtime/hooks.ts` `handleClaudeHook(event, payload)`:
  - pre-tool (matcher Edit|Write|MultiEdit|Read|Bash): never blocks; only injects swarm hot notes.
  - post-tool (Edit|Write|MultiEdit): `runRepoChecks(repoRoot,[file])`; on violation exit 2, stderr from
    `formatViolations`, which appends `\n  Fix: ${fixHint}` per violation.
  - stop: full `runRepoChecks`, block once (stop_hook_active guard); then hot notes, seam repair round, Baton test guard.
- Checks: declarative rules in `src/core/schemas.ts` (`CheckRuleSpecSchema`, each with `message` + optional `fixHint`), run by `src/engine/check-runner.ts`; `CheckViolation {checkId, lessonId, file, line, severity, message, fixHint?, sourceRef}`.
- Hot plane: `FileHotBlackboard` (append-only JSONL) in `src/core/store.ts`; swarm dir `<git-common-dir>/ctx-swarm/<swarmId>/{blackboard.jsonl,roster.json}` via `resolveSwarmContext` (`src/core/worktree-swarm.ts`). Local per-repo home: `getLocalHomeDir(repoRoot, config)` (`src/core/config.ts`), sessions cursor files under `<home>/sessions/`.
- MCP (`src/runtime/mcp-server.ts`): context_pull, context_history, context_check (also prints `(Fix: …)`), context_team, context_propose_lesson, context_post_note.
- Config schema `ContextConfigSchema` in config.ts has `guard: {...}`.

## Changes
1. `src/core/denials.ts` (new)
   - `type DenialSource = "check" | "stop-check" | "shell-workaround"`.
   - `interface DenialRecord { kind: "denied" | "resolved"; at: string /*ISO*/; sessionId?: string; agent?: string; source: DenialSource; ruleId: string; path: string /*repo-relative, posix*/; tool?: string; detail?: string }`.
   - `denialLedgerPath(repoRoot, config)`: if `resolveSwarmContext(repoRoot).blackboardPath` -> `<that dir>/denials.jsonl` (shared by all swarm agents, git common dir); else `<getLocalHomeDir>/denials.jsonl`.
   - `class DenialLedger(file)`: `append(rec)`, `read()` (tolerant: skip bad lines), `recordDenial(rec) -> { attempt: number; previous?: DenialRecord }` where attempt = number of prior "denied" for same (ruleId,path) since the last "resolved" of that (ruleId,path) + 1, `resolvePath(path, ruleIds?, meta)`, `openDenials({ path?, sessionId? })`, `list({ limit, ruleId?, path? })`.
   - Pure helper `detectShellWrite(command, paths): string | null` — returns the open-denial path if a Bash command writes to it (`>`/`>>` redirection, `tee`, `sed -i`, `perl -i`, `cp|mv|install … <path>`, `cat <<… > path`, `python|node -e` containing the path with write/open calls) — conservative regex; reads like `cat`, `grep`, `git diff` are not writes.
2. `src/runtime/hooks.ts`
   - `formatDenial(violations, attemptsByKey)`: neutral wording — `DENIED [ruleId] file:line — message`; repeat -> `REPEAT DENIAL (attempt N, first denied <ISO>)`; footer: "This rule is enforced. The same change through any other tool or command is also blocked and recorded." No `Fix:` line, no alternative tool/command, no "try/instead/use X" text in hook deny output.
   - post-tool: on violations record each in ledger (source "check", tool = payload.tool_name, session); on clean result for that file, `resolvePath(file)`.
   - stop: record violations (source "stop-check"); keep block-once semantics; on clean stop resolve nothing extra (post-tool resolves per file) but resolve any open denial whose file now passes.
   - pre-tool: if tool_name === "Bash" and `detectShellWrite(command, openDenialPaths)` hits -> record (source "shell-workaround") and return exit 2 with neutral message "DENIED [ruleId] <path> has an open denial; writing it through a shell command is a workaround and is blocked (attempt N)". Otherwise existing hot-note behavior unchanged.
   - Extend `HookExecutionResult.injected` with `denials?: number; repeatDenials?: number; workaroundBlocked?: boolean` for CTX_HOOK_LOG.
3. `context_check` keeps `fixHint` (explicit, agent-requested check, not a denial) — leave as is. CLI `dowel check` unchanged.
4. MCP: new tool `context_denials` (args: `limit?`, `path?`, `openOnly?`) returning recent denials, one line each. Do not change existing tools' outputs.
5. Config: `guard.denial_memory: z.object({ enabled: z.boolean().default(true), block_shell_workarounds: z.boolean().default(true) }).default({})`. When disabled: no ledger writes, no pre-tool blocking, deny text still hint-free.
6. README: short "Denial memory" section.

## Tests (vitest; follow tests/hooks.test.ts fixture style: tmp repo, CTX_HOME, writeDeclarativeCheck with fixHint)
- tests/denials.test.ts: append/read; tolerant of corrupt lines; attempt counting per (rule,path); resolved resets count; ledger location local vs swarm (CTX_BLACKBOARD set); `detectShellWrite` table test (writes detected, reads not).
- tests/hooks.test.ts additions:
  - post-tool violation: exit 2, stderr contains `DENIED [no-console-in-auth]`, does NOT contain `Fix:` nor the fixHint text "redacting logger"; ledger has 1 denied record with session/tool/path.
  - second violating post-tool on same file: stderr contains `REPEAT DENIAL (attempt 2`.
  - pre-tool Bash `sed -i '' 's/a/b/' src/auth/login.ts` after a denial -> exit 2, workaroundBlocked; `cat src/auth/login.ts` -> exit 0; Bash write to unrelated file -> exit 0.
  - after a clean post-tool on the file, the same Bash write -> exit 0 (resolved).
  - denial_memory.enabled=false -> no ledger file, Bash not blocked.
- MCP test for `context_denials` if mcp tests make it practical (see tests/mcp-and-replay.test.ts).
- Gate: `npm run typecheck` and `npm test` both green; no existing test edited except to update expected deny text if one asserts `Fix:` in hook output (call it out).

## Non-goals
No LLM in the hook path; no new deps; no changes to seam/test-guard semantics; no blackboard format change.

## Implementation notes / deviations
Verified against hooks.ts, check-runner.ts, schemas.ts, store.ts, config.ts, worktree-swarm.ts, mcp-server.ts and the tests. The "Current design" section is accurate. Changes from the plan:

- **One record per rule+path per hook call.** A file with two `console.log` lines gives two violations; recording both would make the first denial "attempt 2". Hooks dedupe by (ruleId, path) before `recordDenial`.
- **`attempt` stored on denied records.** `recordDenial` computes it anyway; storing it lets `context_denials` label repeats without recounting. Returns `{ attempt, firstAt }` (first denial since last resolve) instead of `previous`, since the deny text needs the first time.
- **Ledger API trimmed.** `DenialLedger` has `read`, `append`, `recordDenial`, `openDenials(path?)`, `resolve(denial, meta)`. No `list()` or `resolvePath()`: the MCP tool filters `read()`, and hooks pick which open denials to resolve.
- **Resolution is per rule+path, not per file.** Post-tool resolves open denials on the edited file whose rule no longer fails; Stop does the same across the repo (its full check). A partial fix resolves only the rules it fixed.
- **Stop records only when it blocks.** With `stop_hook_active` the stop is allowed (exit 0), so nothing is denied and nothing is recorded; open denials still resolve if they pass.
- **Pre-tool re-checks before blocking.** If a Bash write targets a file with an open denial, the hook re-runs the checks on that file. Rules that now pass are resolved and the write is allowed; only still-failing rules block. Without this, a file fixed outside the hooks (e.g. `git checkout -- file`) would stay blocked until the next Stop.
- **`detectShellWrite(command, paths, { repoRoot, cwd? })`.** Added `repoRoot`/`cwd` so absolute, `./` and cwd-relative words resolve to the repo-relative ledger path. Uses a small quote-aware splitter (quotes, escapes, `;` `&` `|` newlines, `>`/`>>`), so `echo "a > file"` and `2>&1` are not writes. Inline scripts count only with a write call (`write`, `append`, or `open(..., 'w'|'a'|'x'|'>')`), so `python -c "print(open(p).read())"` passes. Known ceiling: `cd` inside the command, shell variables, `git apply`, `patch`, `dd` are not detected; the Stop check still catches the result.
- **Workaround `detail`** is the command, redacted with `redactSecrets` and cut to 300 chars, since the ledger can sit in a shared swarm dir.
- **`denialLedgerPath(repoRoot, config?)`** loads the config when it is not passed. Without that, a caller omitting config gets a different slug than one passing it whenever `config.repo` is set.
- **Deny text.** Post-tool and Stop keep their existing headers; lines are `DENIED [rule] file:line` and the rule's message, plus ` REPEAT DENIAL (attempt N, first denied <ISO>)` when N > 1, then the footer. With denial memory disabled the footer is only "This rule is enforced." (nothing is recorded, so it does not claim that). The rule's own `message` is printed as written; if a rule author puts a suggestion in `message`, it shows. Only `fixHint` is dropped.
- **MCP `context_denials` args are snake_case** (`limit`, `path`, `open_only`) to match `include_always`/`token_budget` in the other tools.
- **Existing tests changed:**
  - `tests/hooks.test.ts` Stop test asserted `FAIL [...]` and `Fix: Use the redacting logger.`; now asserts `DENIED [...]` and that the hint is absent.
  - `tests/runtime.test.ts` asserted `FAIL [no-console-jwt]` in post-tool output; now `DENIED [no-console-jwt]`.
  - `tests/assistant-bridge.test.ts` asserted the exact list of 6 MCP tools; now 7 with `context_denials`.
- **CLI `dowel check` and MCP `context_check` unchanged**, both still print `Fix:` (explicit, agent-requested checks, not denials).
