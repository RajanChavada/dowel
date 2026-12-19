# dowel

**Blocks the edits that break your repo's rules, and proves parallel agents' work compiles together before they say done.**

[![Node >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5-brightgreen)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Tests: 323 passing](https://img.shields.io/badge/tests-323%20passing-brightgreen)](tests/)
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

Or install the CLI from npm and wire a repo:

```bash
npm install -g @rajanc/dowel
dowel audit       # lint AGENTS.md / CLAUDE.md paths and draft checks from prose rules
dowel init --ci   # .context/, Claude Code and Codex CLI hooks, MCP config, and the GitHub CI gate
```

**What v0.2.0 enforces:** In Claude Code, through the plugin or `dowel init`, hooks block a violating edit and hold `Stop` once when the session's changes break a rule, so the agent fixes them. A violation left on the retry ends the turn with a `systemMessage`, never a loop. That path is live-verified. `dowel init` also writes Codex CLI hooks, and the hook runtime reads Codex CLI, Cursor, and GitHub Copilot payloads, but those three hosts are payload-verified only: tested against payloads in each host's documented shape, not yet observed in a live session. The CI gate runs the same rules for every host. See [host support](#agent--assistant-integrations).

### 30-Second Demo

[![Watch the 30-second dowel launch demo](docs/assets/dowel-demo-poster.png)](https://github.com/RajanChavada/dowel/raw/main/docs/assets/dowel-launch.mp4)

> **[Watch / download the full 30s 60fps demo (`docs/assets/dowel-launch.mp4`)](https://github.com/RajanChavada/dowel/raw/main/docs/assets/dowel-launch.mp4)**. Two Claude Code agents pass `tsc` separately, the merge breaks, then `dowel` catches the exact error with the peer's new type attached before the agent can say done.
>
> **New in v0.2.0:** **[Watch the 28s v0.2.0 highlight film (`docs/assets/v0.2.0/dowel-v020-launch.mp4`)](https://github.com/RajanChavada/dowel/raw/main/docs/assets/v0.2.0/dowel-v020-launch.mp4)** covering `dowel audit` (3/3 real broken paths), effect-level shell denials (24/24 routes held), and pre-compile seam collision checks (0 `tsc` runs before the catch).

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

1. **Shadow-Merge Seam Verification:** At `Stop`, `dowel` waits for peers' first pass, shadow-merges owned files, runs your typechecker/compiler (`tsc`, `mypy`, `pyright`, Python tracebacks, monorepo `cd <pkg>` paths) plus public barrel and optional smoke checks, and routes *only* errors in that agent's owned files (with peer snippets) back for one bounded repair round. Before the typecheck it reports two lanes changing the same file, a lane changing a file another lane owns, and two new migrations taking the same number. Clean merges spend **`$0` tokens**.
2. **Deterministic Rules, Enforced in Hooks and CI:** Zero-LLM AST, regex, and paired-test rules in `.context/checks/` deny a violating edit in `PostToolUse` and fail `dowel check` in CI on the whole tree. If a file the session changed breaks a rule, `Stop` holds once so the agent fixes it. It never holds twice: if a violation remains on the retry, the agent finishes and dowel prints a `systemMessage` saying it finished without full proof. AST rules use the project's own `typescript`. A hook that cannot load it still enforces every other rule and reports the AST rules it did not run (`[dowel] <rule> not run: <reason>`); `dowel check` fails instead of skipping.
3. **Denial Memory & Hint-Free Enforcement:** Hook denials print `DENIED [ruleId] file:line — message` with **no `Fix:` hint or alternative tool suggestion** (research shows hint lines raise agent bypass rates from `3–30%` to `46–100%`). Open denials live in an append-only `denials.jsonl` ledger (shared across swarm agents), label repeats as `REPEAT DENIAL (attempt N, ...)`, block Bash shell workarounds (`>`, `>>`, `tee`, `sed -i`, `perl -i`, `cp`/`mv`, inline scripts) in `PreToolUse`, hold any later shell command that rewrites a denied file and leaves the violation, and auto-resolve once the rule passes.
4. **Baton Test-Count Regression Guard (`dowel guard`):** Re-runs a pinned test command at `Stop` and rejects turns where passing tests drop or skipped tests increase. A new branch compares against the baseline of the commit it forked from.
5. **Zero-Idle-Cost Swarm Blackboard (`dowel note`):** Agents own directory prefixes and publish exact exported contracts once. Same-author `interface_change` notes collapse to the latest version to prevent ping-pong thrash.
6. **Verbatim Memory:** Captures and locally redacts transcripts from Claude Code, Codex CLI, and Cursor verbatim, distills recurring corrections into `.context/lessons/` and candidate checks backtested against git history (`TP > 0`, `FP = 0`), and syncs across teams via `git_repo` or `s3`.
7. **Assistant MCP Bridge (`dowel mcp`):** Exposes verified repo rules, verbatim session history, denial logs, and controlled writes to coding hosts and personal assistants (local **Nous Hermes** via `stdio`, cloud **xAI Grok Bot** via token-authenticated `--http`) without polluting coding prompts.

### What's New in v0.2.1

- **Published to npm (`@rajanc/dowel@0.2.1`).** Install globally with `npm install -g @rajanc/dowel` or try `npx @rajanc/dowel audit`. `dowel init --ci` now pins `@rajanc/dowel@0.2.1` from npm in `.github/workflows/dowel-gate.yml`.
- **Test-count guard preserves baselines on unreadable or failed runs.** `dowel guard` parses both Node `node:test` spec (the default) and TAP reports, blocks an unreadable exit-0 run without echoing raw runner output when a saved count exists, and never overwrites a passing baseline on a failed run even with `--update-baseline`.
- **Order-independent seam clash retries.** On retry after a pre-compile file or migration clash, `dowel` re-evaluates clashes against every peer's newly published file list after peers arrive, so a repaired clash passes regardless of which agent retries first. If a clash stays unresolved after compilation, the message now states that the merged work was typechecked.

### What's New in v0.2.0

- **`Stop` checks what the session changed.** dowel records a baseline when the session starts, so `Stop` runs the rules on the files the session changed and passes over old violations in files it never touched. `dowel check` and CI still check the whole tree.
- **Rule integrity.** `Stop` holds once if a check in `.context/checks/`, `.context/config.yaml`, or the hooks in `.claude/settings.json` or `.codex/hooks.json` changed during the session: a rule deleted, weakened, or switched from `error` to `warning`, or a hook removed.
- **`severity: warning` now observes.** A warning check records an observed event and never blocks, opens a denial, or holds a shell command. `dowel check` exits 1 only on an `error` violation, and `dowel status` counts observed events per rule. Before v0.2.0 a warning blocked like an error, so a check you marked `warning` by hand stops blocking after you upgrade.
- **Shell commands are judged by their effect.** Every denial pins the sha256 of the file's bytes. After a shell command, dowel re-checks this session's denied files whose bytes changed and holds the command if the violation is still there, whatever route wrote the file.
- **Seam clashes before the typecheck.** The seam check reports `CTX_SEAM_COLLISION` (two lanes changed the same file), `CTX_SEAM_OWNERSHIP` (a lane changed a file another lane owns), and `CTX_SEAM_MIGRATION_DUP` (two new migrations take the same number) before any compiler output. `--owns` is optional and defaults to the files the checkout changes.
- **No silent finish.** A seam command that cannot run (a missing binary, a crash, a timeout) fails the seam check instead of passing it. When `Stop` lets an agent finish without full proof (a rule or the test guard still failing after its one block, a peer that never published, rule files changed, an internal error), it prints `{"systemMessage":"[dowel] Finished without full proof: ..."}`. An orchestrator should read that line as "not proven", never as "passed".
- **Test guard on new branches.** A new branch or a detached HEAD compares against the newest stored baseline from a commit it descends from, so a lane that deletes a test before its first `Stop` is caught.
- **`dowel audit`.** Checks `AGENTS.md`, `CLAUDE.md`, Cursor rules, and Copilot instructions for broken paths, missing `npm run` scripts, duplicated lines, and checks that never run, and turns backticked rules such as "never use `as any`" into `warning` candidate checks. `--write` writes only candidates with zero violations at HEAD. Broken paths and missing scripts exit 1, so it works as a CI lint.
- **More hosts.** `dowel init` and `dowel join` write Codex CLI hooks (`.codex/hooks.json`, matching `Bash` and `apply_patch`) and give `Stop` a 900 s timeout. The `dowel` hooks that v0.1.2 and v0.1.3 wrote are upgraded in place to this release's matchers and `Stop` timeout. A pre-rename `ctx hook stop` entry is kept as written, without the new timeout. The hook runtime reads Codex CLI, Cursor, and Copilot payloads.
- **Worktree safety.** A `git stash` that writes or applies the stash stack in a linked worktree is blocked, because every worktree of the repo shares that stack. `swarm spawn` and `swarm join` name the ignored env files a lane lacks, without reading or copying them.

---

## Benchmarks

Every feature in `dowel` is kept or killed via paired A/B evaluations. We publish wins, limitations, and single-trial flips. Full methodology and per-trial data live in **[docs/BENCHMARKS.md](docs/BENCHMARKS.md)** and [`.context/evals/`](.context/evals/).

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

### v0.2.0 Measured Performance & Guardrail Benchmarks

Measured on 2026-12-11 on an Apple M4 Pro laptop (Node 24.20.0, git 2.54) while other work kept the load average between 20 and 40 (8 to 12 for the audit row). Each row links to its method and rerun command in [docs/BENCHMARKS.md](docs/BENCHMARKS.md#5-v020-measured-performance--guardrail-benchmarks). Where two numbers appear, the first is the npm CLI and the second is the Claude Code plugin's bundled CLI.

| Probe | n | Median | p90 | Floor |
| :--- | ---: | ---: | ---: | :--- |
| [`PreToolUse` hook (Read)](docs/BENCHMARKS.md#hook-and-stop-latency) | 21 each | 60 / 64 ms | 61 / 65 ms | Node start 30 ms; CLI load 35 / 65 ms |
| [`PostToolUse` hook (Edit, one regex rule)](docs/BENCHMARKS.md#hook-and-stop-latency) | 21 each | 62 / 70 ms | 70 / 79 ms | Same |
| [`Stop`, 20,000-file repo, 8 files changed](docs/BENCHMARKS.md#hook-and-stop-latency) | 11 each | 111 / 116 ms | 115 / 173 ms | Same |
| [First `Stop` in a fresh clone of that repo](docs/BENCHMARKS.md#hook-and-stop-latency) | 7 each | 280 / 233 ms | 293 / 259 ms | `git status` alone: 165 ms median, 228 ms p90 |
| [`dowel audit` on 22 public repos](docs/BENCHMARKS.md#dowel-audit-on-22-public-repos) | 110 (22 × 5) | 89 ms | 113 ms | Slowest run 259 ms |

| Guardrail | Result | Limit |
| :--- | :--- | :--- |
| [Audit broken paths that are real](docs/BENCHMARKS.md#dowel-audit-on-22-public-repos) | 3 of 3 | The audit's filters were tuned on this corpus |
| [Audit rule candidates that match the rule's intent](docs/BENCHMARKS.md#dowel-audit-on-22-public-repos) | 2 of 2 | Same |
| [Shell routes that rewrite a denied file and are held](docs/BENCHMARKS.md#shell-bypass-corpus) | 24 of 24 | Self-authored corpus; most routes are caught after the command runs, not before |
| [Trials where 8 lanes joining one swarm at once all land in the roster](docs/BENCHMARKS.md#concurrent-swarm-joins) | 20 of 20 | One machine, plain directories |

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
# From npm:
npm install -g @rajanc/dowel

# Or run audit once without a global install:
npx @rajanc/dowel audit

# Or from source:
git clone https://github.com/RajanChavada/dowel.git && cd dowel
npm install && npm run build && npm link
```

*(Both `dowel` and the legacy alias `ctx` are installed and behave identically.)*

### 2. Initialize a Repository

```bash
dowel init --ci      # scaffolds .context/, wires Claude Code hooks, MCP config for Claude Code and Cursor, adds CI gate
```

Where Codex CLI is installed, or the repo already has `.codex/`, `dowel init` also writes `.codex/hooks.json`. Codex loads it once you trust it in `/hooks`.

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

#### Parallel lanes checklist

1. `dowel swarm spawn` gives each lane its tracked files plus symlinked `node_modules`, `.venv`, and `venv`. Nothing else.
2. dowel never copies or links `.env` files. `swarm spawn` and `swarm join` name the ignored env files a lane lacks. Copy what each lane needs, or let your orchestrator's setup step do it.
3. Give each lane its own dev-server port and database. dowel does not launch your app.
4. Make `test_count_command` run without secrets. Otherwise a lane with no `.env` can fail the `Stop` test guard for environment reasons rather than code.

---

## Agent & Assistant Integrations

| Tool | Hooks in v0.2.0 | What works | Setup |
| :--- | :--- | :--- | :--- |
| **Claude Code** | Live-verified | Hooks deny violating edits and shell workarounds and hold an unfinished `Stop`; MCP tools. | Plugin: `/plugin marketplace add RajanChavada/dowel`, then `/plugin install dowel@dowel`. The marketplace file `.claude-plugin/marketplace.json` points at `plugin/`: manifest `plugin/.claude-plugin/plugin.json`, hooks `plugin/hooks/hooks.json`, bundled CLI `plugin/dist/cli.mjs`, skill `plugin/skills/dowel-swarm/`, command `plugin/commands/dowel-team.md`. Or per repo: `dowel init`. |
| **Codex CLI** | Payload-verified | Hooks on `Bash` commands, `apply_patch` edits, and `Stop`; MCP tools and the CI gate; transcript capture. | `dowel init` writes `.codex/hooks.json` (trust it in `/hooks`); `codex mcp add dowel -- dowel mcp --repo .`; `dowel capture --agent codex`. |
| **Cursor** | Payload-verified | The hook runtime reads Cursor's shell, edit, and stop payloads, but dowel writes no Cursor hook file. MCP tools and the CI gate; transcript capture. | `dowel init` writes `.cursor/mcp.json`; `dowel capture --agent cursor`. |
| **GitHub Copilot** | Payload-verified | The hook runtime reads Copilot's shell, edit, and stop payloads, but dowel writes no Copilot hook file. MCP tools and the CI gate. | Add `dowel mcp --repo .` as a stdio MCP server in Copilot's MCP settings. |
| **Nous Hermes** | None | MCP tools. | `hermes mcp add dowel --command dowel --args mcp -r /path/to/repo` |
| **xAI Grok Bot / Remote** | None | MCP tools over HTTP. | `DOWEL_MCP_TOKEN=your-secret dowel mcp --repo . --http 4318` (see below). |

Live-verified means dowel's hooks have run in real sessions of that host. Payload-verified means the hook runtime is tested against payloads in the shape that host documents (`tests/fixtures/hooks/`), but no live session has been observed yet. In particular, whether Cursor and Copilot honor a `Stop` exit 2 is unconfirmed. The CI gate (`dowel init --ci` writes `.github/workflows/dowel-gate.yml`) runs the same rules before merge for every host.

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

### Recipe: keep tests from mocking your own modules

Save as `.context/checks/no-internal-mocks.check.yaml`. It flags `vi.mock`, `vi.doMock`, and `jest.mock` calls whose module path is relative or uses an `@/` or `~/` alias, and leaves package and `node:` mocks alone.

```yaml
id: no-internal-mocks
lessonId: no-internal-mocks
description: Mock the network edge, not your own modules
scope: ["**/*.test.ts", "**/*.spec.ts", "**/*.test.tsx"]
exclude: []   # required: the default exclude skips test files
rule:
  type: ast_forbid_node
  kind: CallExpression
  textPattern: "^(?:vi|jest)\\.(?:do)?[mM]ock\\(\\s*(?:import\\(\\s*)?['\"`](?:\\.{1,2}/|@/|~/)"
  message: This test mocks an internal module. Mock the network or process edge instead.
```

Keep `exclude: []`. The default exclude (`**/*.test.ts`, `**/*.spec.ts`, `**/dist/**`) removes every file this check targets, so without it the check passes silently. `dowel audit` reports a check like that as one that never runs. Mocking internal modules is a reasonable choice in many codebases, so this ships as a recipe, not a default.

---

## CLI Reference

| Category | Command | Description |
| :--- | :--- | :--- |
| **Setup** | `dowel init [--ci]` | Scaffold `.context/`, wire Claude Code and Codex CLI hooks and MCP config (Claude Code, Cursor), build SQLite index, optional CI workflow. |
| | `dowel join` | Zero-config setup for teammates cloning a `dowel`-enabled repo. |
| | `dowel status` | Show local index stats, active lessons, and deterministic checks. |
| **Swarms** | `dowel swarm spawn <agent>` | Create a disk-light git worktree (symlinked `node_modules`/`.venv`) and join the swarm. |
| | `dowel swarm join` | Join a swarm from an existing worktree or plain directory (`--shared-state`). |
| | `dowel note "<fact>"` | Publish an interface contract, pitfall, or handoff note to the live blackboard. |
| | `dowel swarm status` / `leave` | Inspect live swarm bindings/notes or detach from a swarm. |
| **Enforcement** | `dowel check [files...]` | Run zero-LLM deterministic AST / regex / paired-test rules. |
| | `dowel guard` | Run the Baton-style pinned test-count regression guard. |
| | `dowel audit [--write] [--json]` | Audit agent instruction files for broken paths, missing scripts, duplicates, and checks that never run; draft checks from backticked rules. |
| **Memory & Team** | `dowel capture` | Capture & locally redact Claude Code, Codex, and Cursor transcripts verbatim. |
| | `dowel distill [--promote]` | Distill recurring verbatim signals & PR reviews into lessons and candidate checks. |
| | `dowel history [query]` | Query Warm episodic history (`--depth index \| timeline \| detail`). |
| | `dowel sync` | Sync locally-redacted Warm summaries with `git_repo` or `s3` team store. |
| | `dowel team [--markdown \| --html]` | Render team summary of enforced checks, lessons, expiry, and scorecard. |
| **MCP Bridge** | `dowel mcp [--http <port> --token <bearer>]` | Run the 7-tool MCP server (`stdio` default, or HTTP JSON-RPC that requires `--token` or `DOWEL_MCP_TOKEN`). |
| **Evaluation** | `dowel backtest` / `replay` / `oracle` | Stage A commit backtesting and Stage B held-out PR replay harnesses. |

---

## dowel and Merge Queues (git-mq)

[git-mq](https://github.com/stefanpenner/git-mq) is a local merge queue that lives in Git refs. It serializes landings, runs `[[gates]]` on each candidate merged onto main, bisects batch failures, blocks direct pushes to main, and reads its gate config from the target branch so a candidate cannot weaken its own gates. That proves fit at landing time.

dowel proves fit earlier, when the agent says it is done, inside the live session. It shadow-merges the parallel lanes' in-progress work, routes each error back to the agent that caused it with the peer's code inline, enforces rules on every edit, and catches deleted tests before the agent finishes. dowel has no queue, no landing, and no bisect.

The two compose. `[[gates]] run = "dowel check"` turns dowel's rules into a landing gate, and dowel's seam check flags lanes changing the same file before landing, where git-mq's impact analysis sees the overlap at landing. Two caveats:

- `dowel check` reads checks from the candidate's own tree, so a candidate can delete a check. Inside a session, rule integrity holds `Stop` for that; at the gate, nothing does yet.
- `dowel guard` catches a deleted test only when that machine has stored a baseline for a commit the candidate descends from. With no stored baseline it proves only that the tests pass.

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

# v0.2.0 hook, Stop, and concurrent swarm-join timings (builds a 20,000-file scratch repo)
npm run build:plugin && node evals/perf/run.mjs

# dowel audit precision and latency on 22 public repos at pinned commits
node evals/audit-corpus/run.mjs
```

## License

[MIT](LICENSE)
