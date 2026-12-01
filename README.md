# `dowel` — Keep Parallel Coding Agents Aligned Before They Merge

*(CLI commands: `dowel` or backwards-compatible alias `ctx`)*

**Enforced, not just remembered.** Coding agents routinely ignore written prose rules and silently break each other's interfaces when editing in parallel. `dowel` skips always-on prompt bloat and middleware vector DBs—instead it gives parallel agents a zero-idle-cost contract blackboard, **shadow-merge seam verification** (TypeScript, Python, monorepos), **Baton-style test-count regression guards** at `Stop`, deterministic **AST/CI enforcement checks** visible in `git diff`, and an **Assistant MCP Bridge** for local Hermes and cloud Grok Bot.

---

## Why Enforcement + Seam Checks (Not Another "Memory Layer")

Built and pruned via held-out PR replays and multi-agent benchmarks (full audit log in [.context/evals/scorecard.json](.context/evals/scorecard.json)):
- **Killed:** Always-on / pre-tool prose lesson injection. Across 18 real `sindresorhus/ky` PRs, proactive prose added **`+15.8%` cost** with **`0%` hidden-test lift** and **`0/9` review comments prevented**. All proactive injection was removed.
- **Kept & Proven:**
  1. **Zero-idle-cost Swarm Blackboard (`ctx note`):** Nothing is injected until a peer posts an interface update. Same-author `interface_change` updates collapse to the latest contract to prevent ping-pong thrashing.
  2. **Shadow-Merge Seam Verification (`src/core/seam.ts`):** When an agent finishes (`Stop` hook), `ctx` waits for peers' first pass, shadow-merges everyone's owned files, runs typechecks/compilers (`tsc`, `mypy`, `pyright`, Python tracebacks, monorepo `cd <pkg>` paths) + public barrel checks + optional fast smoke tests, and routes **only** that agent's errors (with peer code snippets) back for one bounded repair round. Passing checks spend **`$0` tokens**.
  3. **Baton-Style Test-Count Regression Guard (`ctx guard` / `Stop` hook):** Re-runs a pinned test command and blocks `Stop` if passing test counts drop or skipped counts rise—catching agents that delete or `.skip` tests to make CI green.
  4. **Deterministic Enforcement (`ctx check` / CI Gate):** Compiles recurring verbatim session & PR review corrections into zero-LLM TypeScript AST / regex / paired-test checks validated via Stage A historical commit backtesting (`TP > 0`, `FP = 0`, `head_debt = 0`).

---

## Honest Empirical Scorecard

We publish both wins and limitations/single-trial flips transparently (full report in [docs/BENCHMARKS.md](docs/BENCHMARKS.md); raw JSON logs in [devsim-scorecard.json](.context/evals/devsim-scorecard.json), [scorecard.json](.context/evals/scorecard.json), [greenfield-scorecard.json](.context/evals/greenfield-scorecard.json)):

| Benchmark & Model | Arm Comparison | Post-Merge Build / Typecheck | Hidden Tests / E2E | Cost Delta | Notes & Caveats |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **DevSim 4-Stage E2E Sprint** *(Opus 5.5, **5 paired trials**)* | Isolated vs **`dowel`** | **`40% → 100%`** (`2/5 → 5/5`) | Stage 2 E2E: **`0% → 100%`** (`0/25 → 25/25`)<br>Final E2E: **`68% → 100%`** (`17/25 → 25/25`) | `+9.7%` (`$1.06 → $1.17`) | **Headline 5-trial result:** Full sprint pass **`20% → 100%`** (`1/5 → 5/5`), cold handoff **`-38%` faster** (`77s → 48s`), `0` regressions. |
| **DevSim 4-Stage E2E Sprint** *(Sonnet, **5 paired trials**)* | Isolated vs **`dowel`** | **`40% → 100%`** (`2/5 → 5/5`) | Stage 2 E2E: **`0% → 20%`** (`0/25 → 5/25`)<br>Final E2E: `20% → 20%` (`5/25 → 5/25`) | `+21.4%` (`$0.36 → $0.44`) | **Disclosed ceiling:** Fixed 100% of merge typecheck breaks (`2/5 → 5/5`), but Sonnet hit a `1/5` single-agent endpoint logic ceiling on both arms. |
| **`sindresorhus/ky` Real PRs** *(Haiku 5.5, **15 runs/arm**)* | Isolated vs Shared vs **`Notes + Seam`** | `15/15 → 10/15 →` **`15/15`** | **`44.6% → 76.2% → 76.3%`** (`+31.7 pts`) | `+44%` vs Haiku (`5.3×` cheaper than Sonnet) | Seam check fixed Haiku's `-33.3 pt` typecheck regression from prose notes alone. |
| **`sindresorhus/ky #830`** *(Sonnet 5.5, clean runs)* | Isolated (N=7) vs **`Notes + Seam` (N=5)** | `3/7 → 4/5` | **`55.4% → 95.3%`** | `+33%` | Eliminated catastrophic `0/73` merge failures (`3/7 → 0/5`). |
| **`honojs/hono #5512`** *(Sonnet 5.5, 3 pairs; Opus 5.5, 1 pair)* | Isolated vs **`Notes + Seam`** | Opus: `0/1 →` **`1/1`** | Sonnet: **`+33.3 pts`** (`3/3` pairs, CI `[8.0, 60.0]`)<br>Opus: `10/25 → 13/25` | Opus: **`-6.1%`** (`$1.32 → $1.24`) | Second-repo confirmation across both Sonnet and Opus. |
| **`roadside-english #4`** *(Next.js + TS, Opus 5.5, 1 pair)* | Isolated vs **`Notes + Seam`** | **`0/1 → 1/1`** | `2/8 → 0/8` *(single-trial flip)* | **`-4.9%`** (`$0.82 → $0.78`) | Fixed 3 broken App Router pages (`Crumb.path` / `FaqItem[]`), but hidden unit test asserted unspoken internal names. |
| **`CacheLane-Rajan #34`** *(TS monorepo, Opus 5.5, 1 pair)* | Isolated vs **`Notes + Seam`** | `1/1 → 1/1` | `0/4 → 0/4` *(unspoken new helper names)* | **`-16.4%`** (`$1.52 → $1.27`), **`2.1×` faster** | Wall clock dropped `294s → 140s` with 3 notes. |
| **`warrantgen` Python Greenfield** *(Opus 5.5, 1 pair)* | Isolated vs **`dowel`** | `import ok` both | E2E `4/5 → 4/5`; `pytest` `12/39 → 11/39` | **`+1.5%`** (`$2.72 → $2.76`) | Pre-frozen API spec left 0 seam breaks; confirmed `+1.5%` zero-harm overhead & `0` false holds on Python. |
| **Frontier single pair (`Fable`, `ky #830`)** | Isolated vs `Seam` | `1/1 → 1/1` | `73/73 → 72/73` | `+8.2%` | **Disclosed:** Frontier-model lift on 1 pair is unproven. |

---

## Quickstart (One-Command Setup)

```bash
npm install -g dowel                 # or: npm run build && npm link (installs both `dowel` and `ctx`)
dowel init --ci                      # auto-detects Claude Code, Codex, Cursor + writes CI gate
```

### Native Claude Code Plugin & Codex CLI
- **Claude Code Plugin:** Repo includes `.claude-plugin/plugin.json`, `hooks/hooks.json`, `skills/dowel-swarm/SKILL.md`, and `commands/dowel-team.md` for native `/plugin install`.
- **Codex CLI:** Register MCP directly via `codex mcp add dowel -- dowel mcp --repo .` and capture sessions with `dowel capture --agent codex`.

### Assistant MCP Bridge (Hermes + Cloud Grok Bot)
Connect personal assistants to your verified coding memory **without polluting coding prompts**:

```bash
# Local stdio MCP (Claude Code, Cursor, Codex, local Nous Hermes):
dowel mcp --repo .

# Lightweight HTTP JSON-RPC MCP (xAI Grok Bot cloud VMs / remote Hermes):
DOWEL_MCP_TOKEN=secret dowel mcp --repo . --http 4318
```

Exposed MCP tools:
- **Read:** `context_pull`, `context_history` (verbatim FTS5 search), `context_check`, `context_team` (enforced rules + scorecard brief)
- **Controlled Write:** `context_propose_lesson` (writes a redacted `status: candidate` lesson in `.context/lessons/` visible in `git diff`), `context_post_note` (pushes a live spec note onto an active coding swarm blackboard)

### Parallel Swarm Coordination (Disk-Light Worktrees or Plain Directories)

```bash
# Spawn sibling git worktrees with symlinked node_modules / .venv (~0 MB extra disk):
ctx swarm spawn data --name sprint-42 --owns src/types/ src/db/
ctx swarm spawn service --name sprint-42 --owns src/services/
ctx swarm spawn api --name sprint-42 --owns src/api/ src/index.ts

# Or join without git worktrees (e.g. SwarmPane, Glassmux, Orca, or separate dirs):
ctx swarm join --name sprint-42 --agent api --owns src/api/ --shared-state /tmp/sprint-42

# Publish exact interface contracts once (owner-authority, anti-thrash):
ctx note "Added RefundConflictError (HTTP 409) in src/types/models.ts; re-export from src/index.ts"
ctx swarm status
```

### Configure Seam Checks, Test-Count Guard & Shared Team Warm Store (`.context/config.yaml`)

```yaml
swarm:
  seam_check_command: "npx tsc --noEmit --pretty false"
  seam_extra_commands:
    - "npx vitest run tests/baseline.test.ts"
  seam_check_barrel: "src/index.ts"
  seam_wait_seconds: 300

guard:
  test_count_command: "npm test"
  allow_test_count_drop: false

storage:
  warm_adapter: "git_repo"   # "local" | "git_repo" | "s3"
  warm_path: "git@github.com:org/team-ctx-warm.git"
```

### Denial memory

- Hook deny messages name the rule, file, line and the rule's message only. No fix hint and no other tool or command to try, because a hint that points at another route measurably raises bypass rates.
- Every denial is appended to `denials.jsonl` with rule, path, session, agent, tool, time and source. In a swarm it sits next to the blackboard; otherwise in the local per-repo home.
- A repeat of the same rule and path before it is resolved is labeled `REPEAT DENIAL (attempt N, ...)`.
- A Bash write (redirect, `tee`, `sed -i`, `cp`/`mv`, inline script) to a file with an open, still-failing denial is blocked by the PreToolUse hook and recorded as `shell-workaround`.
- A clean post-tool or Stop check resolves the denial.
- The `context_denials` MCP tool lists the ledger.

```yaml
guard:
  denial_memory:
    enabled: true
    block_shell_workarounds: true
```

### Standalone & Team Commands

```bash
ctx capture                     # Capture & locally redact Claude Code, Codex, and Cursor transcripts (verbatim)
ctx distill --promote           # Distill recurring verbatim signals -> .context/lessons/*.md & AST checks
ctx check                       # Run zero-LLM deterministic AST / regex / paired-test checks
ctx guard                       # Run Baton-style pinned test-count regression guard
ctx sync                        # Sync locally-redacted warm entries with team git_repo / s3 store
ctx team --markdown             # Render team view of enforced checks, lessons, expiry, and scorecard
```

---

## Validation & Continuous Ratchet (`evals/`)

```bash
npm run build && npm test

# 4-stage DevSim E2E ratchet (requires RATCHET_KEEP before shipping core changes)
node evals/devsim/ratchet.mjs --model opus --trials 1 --max-spend 8

# Multi-file real-repo PR replays (ky, hono, cachelane, roadside-english)
node swarm-bench/real.mjs swarm-bench/real/ky.json run opus 6 830 2 my-label isolated,seam

# Python greenfield rebuild sandbox
node evals/greenfield/run.mjs --repo /path/to/python-repo --model opus --max-spend 8
```
