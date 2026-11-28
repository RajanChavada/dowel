# Agent Context Layer (`ctx`)

An installable context layer that makes coding agents write better code in a repository: it captures sessions and PR feedback, redacts secrets locally, distills path-scoped lessons, promotes recurring lessons into deterministic executable checks, and proves hidden-test lift via held-out PR replay.

## Architecture (3-Plane Design)

| Plane | Location | Purpose |
| :--- | :--- | :--- |
| **Local / Warm Episodic** | `~/.context/<repo>/` (or org S3 bucket) | Private raw transcripts (never committed), redacted dated summaries, fast `<20ms` `node:sqlite` FTS5 index |
| **Repo Cold Truth** | `.context/` in Git | Budgeted `always.md` (`<=400` tokens), path-scoped `lessons/*.md` with expiry, deterministic `checks/*.check.yaml`, and `evals/scorecard.json` |
| **Hot Swarm Blackboard** *(Phase 4 seam)* | `HotBlackboardAdapter` (MCP) | Ephemeral branch/swarm notes with TTL — strictly firewalled from mutating Repo Cold Truth directly |

## Quickstart

```bash
npm install
npm run build
npm test
```

### Onboard a Repository
```bash
# First-time setup (scaffolds .context/, merges Claude Code hooks + .mcp.json, builds SQLite index)
node dist/cli/index.js init --repo /path/to/your-repo --ci

# Teammate joining an already-onboarded repo (zero config)
node dist/cli/index.js join --repo /path/to/your-repo
```

### Core Loop Commands
- `ctx capture` — Read Claude Code disk transcripts, strip secrets locally, write dated Warm summaries.
- `ctx distill [--github owner/repo] [--promote]` — Extract `less_of_y` / `more_of_x` / `add_z` lessons, prune expired ones, and compile recurring lessons into deterministic checks.
- `ctx check [files...]` — Zero-LLM fast runner executing `.context/checks/` (TypeScript AST call/import rules, regex rules, paired test-contract rules).
- `ctx backtest [--github owner/repo]` — **Stage A (`$0` LLM):** Chronologically replay checks across held-out historical commits/PRs in isolated `git worktree`s to catch True Positives (reverts/review comments) and auto-reject noisy checks with False Positives on clean `main`.
- `ctx replay [--github owner/repo]` — **Stage B:** Stratified held-out agent PR replay (git history stripped, hidden tests overlaid) reporting paired hidden-test pass lift with a 95% bootstrap CI.
- `ctx history [query] --depth index|timeline|detail` — Progressive disclosure lookup over Warm summaries.
- `ctx mcp` — Stdio MCP server exposing `context_pull`, `context_history`, and `context_check`.
