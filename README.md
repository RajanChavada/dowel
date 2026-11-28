# Agent Context Layer (`ctx`)

A live coordination, seam-verification, and shared-memory layer for parallel coding agents and engineering teams.

## Empirically Proven Core

Built and iterated via strict held-out PR replays and multi-agent swarm benchmarks (full audit trail in [.context/evals/scorecard.json](.context/evals/scorecard.json)):
- **Killed:** Proactive prose lesson injection (`SessionStart` / `PreToolUse` prose added `+15.8%` cost with `0` hidden-test lift and `0/9` review comments prevented).
- **Proven:** **Live Shared Blackboard (`ctx note`) + Hold-at-Finish Shadow-Merge Seam Verification (`seam.ts`)**:
  - **Zero idle cost:** Nothing is injected until a peer posts a note; passing seam checks spend `$0` tokens.
  - **Haiku 5.5 (15 real `ky` swarms):** `+31.7 pts` hidden-test lift (`44.6% → 76.3%`) and `15/15` post-merge typecheck at `5.3×` lower cost than vanilla Sonnet.
  - **Sonnet 5.5 (`ky #830`):** Eliminated `0/73` broken-build runs (`3/7 → 0/5`) and lifted hidden tests from `55.4% → 95.3%`.

## Real Multi-Worktree Swarm Usage

Run parallel Claude Code / Codex agents in sibling `git worktree`s with zero manual env vars:

```bash
# Worktree 1 (schema & db agent)
ctx swarm join --name sprint-42 --agent data --owns src/types/ src/db/

# Worktree 2 (service agent)
ctx swarm join --name sprint-42 --agent service --owns src/services/

# Worktree 3 (API & barrel entrypoint agent)
ctx swarm join --name sprint-42 --agent api --owns src/api/ src/index.ts

# Any agent posts contract updates to peers:
ctx note "Added RefundConflictError (HTTP 409) in src/types/models.ts; re-export from src/index.ts"

# Inspect active worktrees and live notes:
ctx swarm status
```

Configure shadow-merge seam checks in `.context/config.yaml`:

```yaml
swarm:
  seam_check_command: "npx tsc --noEmit --pretty false"
  seam_extra_commands:
    - "npx vitest run tests/baseline.test.ts"
  seam_check_barrel: "src/index.ts"
  seam_wait_seconds: 300
```

When an agent finishes (`Stop` hook), `ctx` waits for peers' first pass, shadow-merges everyone's owned files, runs typecheck + optional fast tests + public barrel export checks, and routes **only** that agent's errors (with peer code snippets) back for one bounded repair round.

## Stage-Driven End-to-End Validation & Continuous Ratchet (`evals/devsim/`)

Mimics a real 4-stage developer sprint (3 parallel agents + mid-flight PM spec update → git merge & typecheck gate → cold next-day handoff agent → hidden E2E suite) and ratchets changes to `ctx`:

```bash
npm run build && npm test

# Run standalone 4-stage DevSim E2E comparison (isolated vs ctx)
node evals/devsim/run.mjs --model opus --trials 1 --max-spend 8 --label devsim-opus-v1

# Run full continuous ratchet gate (build + unit tests + DevSim E2E)
node evals/devsim/ratchet.mjs --model opus --trials 1 --max-spend 8
```

## Real-Repo Swarm Benchmarks (`swarm-bench/`)

```bash
# Public TypeScript repos (sindresorhus/ky, honojs/hono)
node swarm-bench/real.mjs swarm-bench/real/ky.json run opus 6 830 2 my-label isolated,seam
node swarm-bench/real.mjs swarm-bench/real/hono.json run opus 8 5512,5594 1 my-label isolated,seam
```
