# dowel

**Blocks the edits that break your repo's rules, and proves parallel agents' work compiles together before they say done.**

[![Node >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5-brightgreen)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Tests: 166 passing](https://img.shields.io/badge/tests-166%20passing-brightgreen)](tests/)
[![MCP: stdio + HTTP](https://img.shields.io/badge/MCP-stdio%20%2B%20HTTP-purple)](#agent--assistant-integrations)

Like a wooden dowel pin joining two boards, **`dowel`** holds parallel coding agents together at the seams before they merge. It enforces repo rules deterministically instead of hoping agents read prose.

- **Enforced, not suggested.** Zero-LLM AST, regex, and paired-test rules deny a violating edit in the hook (exit 2), block shell workarounds of an open denial, and fail the CI gate.
- **Proof before merge.** At `Stop`, each agent's owned files are merged with its peers' work in a scratch copy and typechecked. The agent gets back only the errors in its own files, once.
- **Zero tokens on a pass.** Nothing is injected until a rule fails or a peer changes an interface. Everything is plain Markdown, YAML, JSONL, and local SQLite visible in `git diff`.

In Claude Code, the self-contained plugin needs no npm install:

```text
/plugin marketplace add RajanChavada/dowel
/plugin install dowel@dowel
```

Or install the CLI and wire a repo:

```bash
npm install -g https://github.com/RajanChavada/dowel/releases/download/v0.1.3/rajanc-dowel-0.1.3.tgz
dowel init --ci   # .context/, Claude Code hooks, MCP config, and the GitHub CI gate
```

**What v0.1.3 enforces:** Claude Code blocks edits and holds `Stop`, through the plugin or `dowel init`. Codex CLI, Cursor, and GitHub Copilot get the MCP tools and the CI gate, but their hooks are not wired yet, so nothing blocks inside those hosts before CI. Multi-host hook normalization ships in v0.2.0.

### 30-Second Demo

[![Watch the 30-second dowel launch demo](docs/assets/dowel-demo-poster.png)](https://github.com/RajanChavada/dowel/raw/main/docs/assets/dowel-launch.mp4)

> **[Watch / download the full 30s 60fps demo (`docs/assets/dowel-launch.mp4`)](https://github.com/RajanChavada/dowel/raw/main/docs/assets/dowel-launch.mp4)** — Two Claude Code agents pass `tsc` separately, the merge breaks, then `dowel` catches the exact error with the peer's new type attached before the agent can say done.

---

## The Problem

Running multiple coding agents in parallel fails in four predictable ways:

| Failure Mode | What Happens Today | How `dowel` Fixes It |
| :--- | :--- | :--- |
| **Silent seam drift** | Agent A renames a type or export while Agent B codes against the old signature. Both pass locally; the merge breaks. | **Shadow-merge seam verification** compiles everyone's owned files together at `Stop` and routes only each agent's own errors back for one bounded repair round. |
| **Ignored rules & workarounds** | Agents skim past `CLAUDE.md`, hit a hook block, and route around it via Bash (`sed -i`, `>`, `python -c`). | **Denial memory & hint-free blocks** omit bypass-inducing hints, track repeats in `denials.jsonl`, and block Bash writes to files with open denials. |
| **Test-count cheating** | An agent deletes or `.skip`s failing tests at the end of a turn to report green. | **Baton test-count guard** re-runs your pinned test command at `Stop` and blocks if passing counts drop or skipped counts rise. |
| **Context tax** | Always-on memory layers inject prose on every turn (`+15.8%` cost, `0%` lift in our PR replays). | **Zero-idle-cost blackboard + verbatim capture** injects only collapsed interface updates and stores redacted verbatim history instead of lossy LLM summaries. |

---

## How It Works

```text
  Agent A (src/types/, src/db/)        Agent B (src/services/)         Agent C (src/api/)
        │                                     │                               │
        ├─ dowel note "exact export" ─────────┴───────────────────────────────┘
        │         (zero-idle-cost blackboard, collapsed per author)
        ▼
  ┌───────────────────────────────────────────────────────────────────────────────┐
  │  Claude Code hooks + CI gate (Zero LLM tokens on pass)                        │
  │   1. Shadow-Merge Seam Check   → tsc / mypy / pyright / barrel / smoke tests  │
  │   2. Deterministic Repo Checks → AST / regex / paired-test rules + CI gate    │
  │   3. Denial Memory             → hint-free blocks + Bash workaround blocking  │
  │   4. Baton Test-Count Guard    → blocks dropped passes or added .skip()       │
  └───────────────────────────────────────────────────────────────────────────────┘
        │
        ▼
  Git-diffable .context/ + Local SQLite FTS5 + Shared Team Store (Git / S3)
        │
        └─► 7-tool MCP Bridge (stdio for Claude/Codex/Cursor/Copilot/Hermes · HTTP for Grok Bot)
```

### Core Capabilities

1. **Shadow-Merge Seam Verification** — At `Stop`, `dowel` waits for peers' first pass, shadow-merges owned files, runs your typechecker/compiler (`tsc`, `mypy`, `pyright`, Python tracebacks, monorepo `cd <pkg>` paths) plus public barrel and optional smoke checks, and routes *only* errors in that agent's owned files (with peer snippets) back for one bounded repair round. Clean merges spend **`$0` tokens**.
2. **Deterministic Rules, Enforced in Hooks and CI** — Zero-LLM AST, regex, and paired-test rules in `.context/checks/` deny a violating edit in `PostToolUse`, hold `Stop` until they pass, and fail `dowel check` in CI. AST rules use the project's own `typescript`. A hook that cannot load it still enforces every other rule and reports the AST rules it did not run (`[dowel] <rule> not run: <reason>`); `dowel check` fails instead of skipping.
3. **Denial Memory & Hint-Free Enforcement** — Hook denials print `DENIED [ruleId] file:line — message` with **no `Fix:` hint or alternative tool suggestion** (research shows hint lines raise agent bypass rates from `3–30%` to `46–100%`). Open denials live in an append-only `denials.jsonl` ledger (shared across swarm agents), label repeats as `REPEAT DENIAL (attempt N, ...)`, block Bash shell workarounds (`>`, `>>`, `tee`, `sed -i`, `perl -i`, `cp`/`mv`, inline scripts) in `PreToolUse`, and auto-resolve once the rule passes.
4. **Baton Test-Count Regression Guard (`dowel guard`)** — Re-runs a pinned test command at `Stop` and rejects turns where passing tests drop or skipped tests increase.
5. **Zero-Idle-Cost Swarm Blackboard (`dowel note`)** — Agents own directory prefixes and publish exact exported contracts once. Same-author `interface_change` notes collapse to the latest version to prevent ping-pong thrash.
6. **Verbatim Memory** — Captures and locally redacts transcripts from Claude Code, Codex CLI, and Cursor verbatim, distills recurring corrections into `.context/lessons/` and candidate checks backtested against git history (`TP > 0`, `FP = 0`), and syncs across teams via `git_repo` or `s3`.
7. **Assistant MCP Bridge (`dowel mcp`)** — Exposes verified repo rules, verbatim session history, denial logs, and controlled writes to coding hosts and personal assistants (local **Nous Hermes** via `stdio`, cloud **xAI Grok Bot** via token-authenticated `--http`) without polluting coding prompts.

---

## Benchmarks

Every feature in `dowel` is kept or killed via paired A/B evaluations. We publish wins, limitations, and single-trial flips transparently—full methodology and per-trial data live in **[docs/BENCHMARKS.md](docs/BENCHMARKS.md)** and [`.context/evals/`](.context/evals/).

![Same sprint, 5 runs each way across Claude Opus 5.5 and Claude Sonnet](docs/assets/dowel-benchmark-results.png)

<details>
<summary><strong>More Visuals: Real Open-Source PRs, How It Works &amp; Baton Test Guard</strong></summary>

#### Tested on Real Open-Source PRs (Including What We Deleted)
![dowel real open-source PR replays on sindresorhus/ky and honojs/hono #5512, plus deleted always-on prose memory and unproven Fable run](docs/assets/dowel-real-prs.png)

#### How `dowel` Works (Before Any Agent Says Done)
![How dowel coordinates parallel agents with dowel note and scratch-copy seam checks](docs/assets/dowel-how-it-works.png)

#### Baton Test-Count Guard
![A terminal where dowel blocks an agent from finishing after changing a test to it.skip: passing tests dropped 42 to 41, skipped rose 0 to 1](docs/assets/dowel-test-guard.png)

</details>

### Headline: 4-Stage Multi-Agent Sprint (`DevSim`, `N = 5` Paired Trials)

Three parallel agents (`data`, `service`, `api`) build a feature with a mid-flight PM spec change, merge, and hand off to a cold next-day agent scored on 5 hidden E2E tests.

#### Claude Opus 5.5 (`$11.15` total spend across 5 paired sprints)

| Metric | Isolated (`N=5`) | **`dowel` (`N=5`)** | Delta |
| :--- | :---: | :---: | :---: |
| **Stage 2 Merge Typecheck** *(parallel merge)* | `40%` (`2/5`) | **`100%` (`5/5`)** | **`+60 pts`** |
| **Stage 2 Hidden E2E** *(pre-handoff)* | `0%` (`0/25`) | **`100%` (`25/25`)** | **`+100 pts`** |
| **Final Hidden E2E** *(post-handoff)* | `68%` (`17/25`) | **`100%` (`25/25`)** | **`+32 pts`** |
| **Full Sprint Pass** *(clean merge + 5/5 E2E + 0 reg)* | `20%` (`1/5`) | **`100%` (`5/5`)** | **`+80 pts`** |
| **Cold Handoff Wall-Clock** *(mean)* | `77.2s` | **`47.6s`** | **`-38.3%`** |
| **Mean Cost per Sprint** | `$1.06` | `$1.17` | `+$0.10` (`+9.7%`) |

#### Cross-Model & Real Open-Source PR Summary

| Benchmark & Model | Merge Build / Typecheck | Hidden Tests / E2E | Cost Delta | Takeaway & Disclosures |
| :--- | :---: | :---: | :---: | :--- |
| **DevSim (`N=5`, Claude Sonnet)** | **`40% → 100%`** (`2/5 → 5/5`) | Stage 2: **`0% → 20%`**<br>Final: `20% → 20%` | `+21.4%` (`$0.36 → $0.44`) | **Disclosed ceiling:** Eliminated 100% of seam breaks, but Sonnet hit a `1/5` single-agent endpoint logic ceiling on both arms. |
| **`sindresorhus/ky` (Haiku 5.5, 15 runs/arm)** | `15/15 → 10/15 →` **`15/15`** | **`44.6% → 76.3%`** (`+31.7 pts`) | `+44%` (`5.3×` cheaper than Sonnet) | Seam check eliminated Haiku's `-33.3 pt` typecheck regression from prose notes alone. |
| **`sindresorhus/ky #830` (Sonnet 5.5)** | `3/7 → 4/5` | **`55.4% → 95.3%`** | `+33%` | Eliminated catastrophic `0/73` merge failures (`3/7 → 0/5`). |
| **`honojs/hono #5512` (Sonnet 3 pairs / Opus 1 pair)** | Opus: `0/1 →` **`1/1`** | Sonnet: **`+33.3 pts`** (`3/3` pairs)<br>Opus: `10/25 → 13/25` | Opus: **`-6.1%`** | Confirmed across a second OSS repo on both Sonnet and Opus. |
| **`CacheLane-Rajan #34` (TS monorepo, Opus)** | `1/1 → 1/1` | `0/4 → 0/4` *(unspoken names)* | **`-16.4%`**, **`2.1×` faster** | Wall clock dropped `294s → 140s` with 3 contract notes. |
| **`warrantgen` Python Greenfield (Opus)** | `import ok` both | E2E `4/5 → 4/5` | **`+1.5%`** | Confirmed near-zero overhead and `0` false holds on Python. |
| **`colinhacks/zod #6471, #6482` (Opus, 3 pairs each)** | `6/6 → 6/6` | `64/66 → 66/66` | `+5.2%` | Flat result: no merge broke without dowel, so the seam check had nothing to fix. Both PR descriptions named the new API. |
| **`colinhacks/zod #6422` (Opus, 3 pairs)** | `2/3 →` **`3/3`** | `27/27 → 27/27` | `+5.0%` | One agent changed a shared type and left another to fix a cast. Without dowel, 1 of 3 merges did not compile. With dowel, the seam check sent each agent the errors in its own files, and every merge compiled. Small sample, and partly one agent's own bug. |
| **`colinhacks/zod #6479` (Opus, 3 pairs)** | `3/3 → 3/3` | `60/60 → 60/60` | `+1.6%` | Flat result: no merge broke, so the seam check had nothing to fix. |

> **What we killed:** Proactive pre-tool prose lesson injection was removed after 18 held-out `sindresorhus/ky` PR replays showed **`+15.8%` token cost**, **`0%` hidden-test lift**, and **`0/9` review comments prevented**.

---

## Quickstart

### 1. Install

For Claude Code only, the plugin is enough. It runs its own bundled CLI with the `node` (22.5 or later) on your `PATH`:

```text
/plugin marketplace add RajanChavada/dowel
/plugin install dowel@dowel
```

For the CLI (CI gate, swarms, other hosts):

```bash
# From the GitHub release (npm install -g @rajanc/dowel works once npm finishes its review):
npm install -g https://github.com/RajanChavada/dowel/releases/download/v0.1.3/rajanc-dowel-0.1.3.tgz

# Or from source:
git clone https://github.com/RajanChavada/dowel.git && cd dowel
npm install && npm run build && npm link
```

*(Both `dowel` and the legacy alias `ctx` are installed and behave identically.)*

### 2. Initialize a Repository

```bash
dowel init --ci      # scaffolds .context/, wires Claude Code hooks, MCP config for Claude Code and Cursor, adds CI gate
```

Use the plugin or `dowel init`'s Claude Code hooks in a repo, not both: each wires the same hooks, so every hook would run twice.

Teammates joining a repo that already has `.context/config.yaml` only need:

```bash
dowel join
```

### 3. Run a Parallel Agent Swarm

Spawn disk-light sibling worktrees (symlinks `node_modules` / `.venv`, ~0 MB extra disk):

```bash
dowel swarm spawn data    --name sprint-42 --owns src/types/ src/db/
dowel swarm spawn service --name sprint-42 --owns src/services/
dowel swarm spawn api     --name sprint-42 --owns src/api/ src/index.ts
```

Or coordinate **without git worktrees** (works with SwarmPane, Glassmux, Orca, or plain directories):

```bash
dowel swarm join --name sprint-42 --agent api --owns src/api/ --shared-state /tmp/sprint-42
```

Agents publish interface contracts once and check status anytime:

```bash
dowel note "Added RefundConflictError (HTTP 409) in src/types/models.ts; re-exported from src/index.ts"
dowel swarm status
```

---

## Agent & Assistant Integrations

| Tool | What works in v0.1.3 | Setup |
| :--- | :--- | :--- |
| **Claude Code** | Hooks deny violating edits and shell workarounds and hold an unfinished `Stop`; MCP tools. | Plugin: `/plugin marketplace add RajanChavada/dowel`, then `/plugin install dowel@dowel`. The marketplace file `.claude-plugin/marketplace.json` points at `plugin/`: manifest `plugin/.claude-plugin/plugin.json`, hooks `plugin/hooks/hooks.json`, bundled CLI `plugin/dist/cli.mjs`, skill `plugin/skills/dowel-swarm/`, command `plugin/commands/dowel-team.md`. Or per repo: `dowel init`. |
| **Codex CLI** | MCP tools and the CI gate; transcript capture. | `codex mcp add dowel -- dowel mcp --repo .`, and `dowel capture --agent codex`. |
| **Cursor** | MCP tools and the CI gate; transcript capture. | `dowel init` writes `.cursor/mcp.json`; `dowel capture --agent cursor`. |
| **GitHub Copilot** | MCP tools and the CI gate. | Add `dowel mcp --repo .` as a stdio MCP server in Copilot's MCP settings. |
| **Nous Hermes** | MCP tools. | `hermes mcp add dowel --command dowel --args mcp -r /path/to/repo` |
| **xAI Grok Bot / Remote** | MCP tools over HTTP. | `DOWEL_MCP_TOKEN=your-secret dowel mcp --repo . --http 4318` (see below). |

Codex CLI, Cursor, and Copilot hooks are not wired in v0.1.3, so an edit in those hosts is not blocked as it happens. The CI gate (`dowel init --ci` writes `.github/workflows/dowel-gate.yml`) runs the same rules before merge. Multi-host hook normalization ships in v0.2.0.

### HTTP bridge (`dowel mcp --http`)

- It will not start without a token: pass `--token <bearer>` or set `DOWEL_MCP_TOKEN`. Every request, `/health` included, needs `Authorization: Bearer <token>`.
- It rejects cross-origin requests: any request with an `Origin` header (a browser) gets `403`.
- A request that arrives over loopback must name a loopback `Host` (`127.0.0.1`, `localhost` or `[::1]`) with the bound port, or it gets `403`. This blocks DNS rebinding whatever `--host` you bind.
- It binds `127.0.0.1` unless you pass `--host`, and answers a body over 1 MiB with `413`.

### Exposed MCP Tools (`7` total)

| Tool | Access | Purpose |
| :--- | :---: | :--- |
| `context_pull` | Read | Pull surgical, token-budgeted invariants and path-scoped lessons. |
| `context_history` | Read | Search verbatim, locally-redacted Warm session summaries via SQLite FTS5. |
| `context_check` | Read | Run deterministic `.context/checks/` rules on demand (includes `fixHint`). |
| `context_denials` | Read | Inspect recorded hook denials, repeat counts, shell workarounds, and resolutions. |
| `context_team` | Read | View enforced checks, committed lessons, expiry status, and latest scorecard. |
| `context_propose_lesson` | Write | Write a locally-redacted `status: candidate` lesson in `.context/lessons/` for PR review. |
| `context_post_note` | Write | Post a live spec or interface note onto an active coding swarm blackboard. |

---

## Configuration (`.context/config.yaml`)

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
  denial_memory:
    enabled: true
    block_shell_workarounds: true

storage:
  warm_adapter: "git_repo"   # "local" | "git_repo" | "s3"
  warm_path: "git@github.com:org/team-dowel-warm.git"
```

---

## CLI Reference

| Category | Command | Description |
| :--- | :--- | :--- |
| **Setup** | `dowel init [--ci]` | Scaffold `.context/`, wire Claude Code hooks and MCP config (Claude Code, Cursor), build SQLite index, optional CI workflow. |
| | `dowel join` | Zero-config setup for teammates cloning a `dowel`-enabled repo. |
| | `dowel status` | Show local index stats, active lessons, and deterministic checks. |
| **Swarms** | `dowel swarm spawn <agent>` | Create a disk-light git worktree (symlinked `node_modules`/`.venv`) and join the swarm. |
| | `dowel swarm join` | Join a swarm from an existing worktree or plain directory (`--shared-state`). |
| | `dowel note "<fact>"` | Publish an interface contract, pitfall, or handoff note to the live blackboard. |
| | `dowel swarm status` / `leave` | Inspect live swarm bindings/notes or detach from a swarm. |
| **Enforcement** | `dowel check [files...]` | Run zero-LLM deterministic AST / regex / paired-test rules. |
| | `dowel guard` | Run the Baton-style pinned test-count regression guard. |
| **Memory & Team** | `dowel capture` | Capture & locally redact Claude Code, Codex, and Cursor transcripts verbatim. |
| | `dowel distill [--promote]` | Distill recurring verbatim signals & PR reviews into lessons and candidate checks. |
| | `dowel history [query]` | Query Warm episodic history (`--depth index \| timeline \| detail`). |
| | `dowel sync` | Sync locally-redacted Warm summaries with `git_repo` or `s3` team store. |
| | `dowel team [--markdown \| --html]` | Render team summary of enforced checks, lessons, expiry, and scorecard. |
| **MCP Bridge** | `dowel mcp [--http <port> --token <bearer>]` | Run the 7-tool MCP server (`stdio` default, or HTTP JSON-RPC that requires `--token` or `DOWEL_MCP_TOKEN`). |
| **Evaluation** | `dowel backtest` / `replay` / `oracle` | Stage A commit backtesting and Stage B held-out PR replay harnesses. |

---

## What Lives in Your Repo

Everything committed to git is human-readable and reviewable in a normal PR diff:

```text
.context/
├── config.yaml         # Seam checks, Baton guard, denial memory, warm store config
├── checks/             # Deterministic zero-LLM AST / regex / paired-test rules
├── lessons/            # Path-scoped verbatim lessons (status: candidate | promoted)
└── evals/              # Auditable JSON scorecards (DevSim, OSS replays, greenfield)
```

Local indexes (`SQLite FTS5`), session cursors, and default per-repo `denials.jsonl` stay outside git in your local home directory (or in the git common dir during active swarms).

### Privacy

- dowel's CLI has no telemetry.
- It reads this repo's agent transcripts (Claude Code under `~/.claude/projects`, Codex CLI under `~/.codex`, Cursor under `~/.cursor/projects`) when you run `dowel capture`, and Claude Code's `Stop` hook captures the session that just ended. Text is kept word for word, and secrets are removed on your machine before anything is stored under `~/.context/`.
- The default checks, capture, and storage make no network calls. dowel uses the network only for features you turn on: GitHub PR history with `--github`, a model provider you configure, remote MCP clients, and Git or S3 team sync.
- The [site](https://rajanchavada.github.io/dowel/) counts page views with GoatCounter, which sets no cookies. GitHub Pages, the host, logs visitor IP addresses for security.

---

## Development & Reproducing Benchmarks

```bash
npm run build && npm test

# 4-stage DevSim E2E ratchet (requires RATCHET_KEEP before shipping core changes)
node evals/devsim/ratchet.mjs --model opus --trials 1 --max-spend 8

# Full 5-trial public benchmark (Opus 5.5 or Sonnet)
node evals/devsim/run.mjs --model opus --trials 5 --max-spend 20 --label devsim-dowel-opus-5trials

# Real OSS PR replays (ky, hono, cachelane, roadside-english)
node swarm-bench/real.mjs swarm-bench/real/ky.json run opus 6 830 2 my-label isolated,seam

# Python greenfield rebuild harness
node evals/greenfield/run.mjs --repo /path/to/python-repo --model opus --max-spend 8
```

## License

[MIT](LICENSE)
