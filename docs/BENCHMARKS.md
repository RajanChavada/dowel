# `dowel` Public Benchmark Report

**Date:** 2026-11-30 (v0.2.0 measurements in section 5: 2026-12-11)  
**Methodology:** Paired A/B evaluations comparing **Isolated** parallel coding agents against **`dowel`** (zero-idle-cost owner-authority blackboard `dowel note`, `PreToolUse` note delivery, `Stop` hold-at-finish + shadow-merge seam verification, and verbatim Warm handoff). All raw JSON scorecards are committed in [`.context/evals/`](../.context/evals/) so every number below is auditable and reproducible.

We report **both wins and limitations/flips**, including where a weaker model hit a single-agent logic ceiling and where single-trial OSS replays flipped.

![Parallel merges that compiled, without dowel and with dowel: merge typecheck 2/5 to 5/5, hidden E2E at merge 0/25 to 25/25, full sprint pass 1/5 to 5/5. Claude Opus 5.5, 5 paired runs.](assets/dowel-benchmark-results.png)

### How `dowel` Evaluates Parallel Agents &amp; Onboards New Repos

![How dowel benchmarks parallel agents and onboards new repos](assets/dowel-eval-methodology.png)

### How Benchmark Ratcheting Shaped `dowel`

![Four dowel features and the measured result that kept or killed each: always-on prose memory was killed; shared notes, the seam check and warm handoff were kept](assets/dowel-benchmark-journey.png)

---

## 1. Headline Multi-Trial Result: DevSim 4-Stage E2E Sprint (`N = 5` Paired Trials per Model)

**Setup (`evals/devsim/run.mjs`):** Three parallel agents (`data`, `service`, `api`) build partial refunds, idempotency, webhooks, and tenant refund summaries inside a TypeScript service (`LedgerFlow`), with a **mid-flight PM spec change** delivered only to the `data` owner (`integer refundCents`, `RefundConflictError` HTTP 409, `getRefundSummary`). Stage 2 merges their branches and runs `tsc` + hidden E2E tests. Stage 3 spawns a **cold next-day handoff agent** with zero chat history. Stage 4 scores all 5 hidden end-to-end tests + baseline regression tests.

### Claude Opus 5.5 (`devsim-dowel-opus-5trials`, 5 paired trials, total spend `$11.15`)

| Metric | Isolated (`N=5`) | **`dowel` (`N=5`)** | Delta |
| :--- | :---: | :---: | :---: |
| **Stage 2 Merge Typecheck** *(parallel merge)* | `2/5` (`40%`) | **`5/5` (`100%`)** | **`+60 pts`** |
| **Stage 2 Hidden E2E** *(25 tests, pre-handoff)* | `0/25` (`0%`) | **`25/25` (`100%`)** | **`+100 pts`** |
| **Final Hidden E2E** *(25 tests, post-handoff)* | `17/25` (`68%`) | **`25/25` (`100%`)** | **`+32 pts`** |
| **Full Sprint Pass Rate** *(clean merge + 5/5 E2E + 0 reg)* | `1/5` (`20%`) | **`5/5` (`100%`)** | **`+80 pts`** |
| **Baseline Regressions** | `0` | **`0`** | `0` |
| **Cold Handoff Wall-Clock** *(Stage 3 mean)* | `77.2s` | **`47.6s`** | **`-38.3%`** |
| **Stage 1 Parallel Wall-Clock** *(mean)* | `80.4s` | `96.2s` | `+19.7%` |
| **Mean Cost per Sprint** | `$1.06` | `$1.17` | `+$0.10` (`+9.7%`) |

Per-trial breakdown (`t1`–`t5`):
- **Isolated:** Stage 2 `tsc` = `✓ ✗ ✗ ✓ ✗`, Stage 2 E2E = `0/5, 0/5, 0/5, 0/5, 0/5`, Final E2E = `5/5, 5/5, 1/5, 1/5, 5/5`
- **`dowel`:** Stage 2 `tsc` = `✓ ✓ ✓ ✓ ✓`, Stage 2 E2E = `5/5, 5/5, 5/5, 5/5, 5/5`, Final E2E = `5/5, 5/5, 5/5, 5/5, 5/5` (`3, 5, 3, 3, 3` notes posted)

---

### Claude Sonnet (`devsim-dowel-sonnet-5trials`, 5 paired trials, total spend `$4.01`)

| Metric | Isolated (`N=5`) | **`dowel` (`N=5`)** | Delta |
| :--- | :---: | :---: | :---: |
| **Stage 2 Merge Typecheck** *(parallel merge)* | `2/5` (`40%`) | **`5/5` (`100%`)** | **`+60 pts`** |
| **Stage 2 Hidden E2E** *(25 tests, pre-handoff)* | `0/25` (`0%`) | **`5/25` (`20%`)** | **`+20 pts`** |
| **Final Hidden E2E** *(25 tests, post-handoff)* | `5/25` (`20%`) | `5/25` (`20%`) | `0 pts` |
| **Full Sprint Pass Rate** | `0/5` (`0%`) | `0/5` (`0%`) | `0 pts` |
| **Mean Cost per Sprint** | `$0.36` | `$0.44` | `+$0.08` (`+21.4%`) |

Per-trial breakdown (`t1`–`t5`):
- **Isolated:** Stage 2 `tsc` = `✓ ✓ ✗ ✗ ✗`, Stage 2 E2E = `0/5` all 5 trials, Final E2E = `1/5` all 5 trials
- **`dowel`:** Stage 2 `tsc` = `✓ ✓ ✓ ✓ ✓`, Stage 2 E2E = `1/5` all 5 trials, Final E2E = `1/5` all 5 trials (`3, 4, 4, 4, 4` notes posted)

> **Honest failure analysis (Sonnet):** `dowel` delivered the exact same **`40% → 100%`** cross-agent merge-typecheck win on Sonnet as on Opus, and ensured `RefundConflictError` was cleanly exported from `src/index.ts` on 5/5 trials before handoff (`0/25 → 5/25` Stage 2 E2E). However, Sonnet's `api`/`service` agents failed the remaining 4 hidden E2E assertions on **both** arms due to single-agent endpoint logic bugs (missing response fields, HTTP `200` returned instead of `400` on invalid floats, mismatched refund totals). We also observed higher Stage 1 wall-clock on Sonnet (`321.4s` vs `30.0s`) when one agent hit the `seam_wait_seconds: 300` hold barrier. **Takeaway:** `dowel` eliminates cross-agent interface drift, not single-agent business-logic errors, and works best when paired with a model capable of solving the underlying task.

---

## 2. Real Open-Source PR Replays & Python Greenfield Evaluation

Full history in [`.context/evals/scorecard.json`](../.context/evals/scorecard.json) and [`.context/evals/greenfield-scorecard.json`](../.context/evals/greenfield-scorecard.json):

| Benchmark & Model | Arm Comparison | Post-Merge Build / Typecheck | Hidden Tests / E2E | Cost Delta | Notes & Disclosures |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **`sindresorhus/ky` Real PRs** *(Haiku 5.5, 15 runs/arm)* | Isolated vs Shared vs **`Notes + Seam`** | `15/15 → 10/15 →` **`15/15`** | **`44.6% → 76.2% → 76.3%`** (`+31.7 pts`) | `+44%` vs Haiku (`5.3×` cheaper than Sonnet) | Seam check fixed Haiku's `-33.3 pt` typecheck regression caused by prose notes alone. |
| **`sindresorhus/ky #830`** *(Sonnet 5.5, clean runs)* | Isolated (`N=7`) vs **`Notes + Seam` (`N=5`)** | `3/7 → 4/5` | **`55.4% → 95.3%`** | `+33%` | Eliminated catastrophic `0/73` merge failures (`3/7 → 0/5`). |
| **`honojs/hono #5512`** *(Sonnet 5.5, 3 pairs; Opus 5.5, 1 pair)* | Isolated vs **`Notes + Seam`** | Opus: `0/1 →` **`1/1`** | Sonnet: **`+33.3 pts`** (`3/3` pairs, CI `[8.0, 60.0]`)<br>Opus: `10/25 → 13/25` | Opus: **`-6.1%`** (`$1.32 → $1.24`) | Second-repo confirmation across both Sonnet and Opus. |
| **`roadside-english #4`** *(Next.js + TS, Opus 5.5, 1 pair)* | Isolated vs **`Notes + Seam`** | **`0/1 → 1/1`** | `2/8 → 0/8` *(single-trial flip)* | **`-4.9%`** (`$0.82 → $0.78`) | Fixed 3 broken App Router pages (`Crumb.path` / `FaqItem[]`), but hidden unit test asserted unspoken internal names. |
| **`CacheLane-Rajan #34`** *(TS monorepo, Opus 5.5, 1 pair)* | Isolated vs **`Notes + Seam`** | `1/1 → 1/1` | `0/4 → 0/4` *(unspoken new helper names)* | **`-16.4%`** (`$1.52 → $1.27`), **`2.1×` faster** | Wall clock dropped `294s → 140s` with 3 notes. |
| **`warrantgen` Python Greenfield** *(Opus 5.5, 1 pair)* | Isolated vs **`dowel`** | `import ok` both | E2E `4/5 → 4/5`; `pytest` `12/39 → 11/39` | **`+1.5%`** (`$2.72 → $2.76`) | Pre-frozen API spec left 0 seam breaks; confirmed `+1.5%` zero-harm overhead & `0` false holds on Python. |
| **Frontier single pair (`Fable`, `ky #830`)** | Isolated vs `Seam` | `1/1 → 1/1` | `73/73 → 72/73` | `+8.2%` | **Disclosed:** Frontier-model lift on 1 pair is unproven. |
| **`colinhacks/zod #6471, #6482`** *(Opus 5.5, 3 pairs each)* | Isolated vs **`Notes + Seam`** | `6/6 → 6/6` | `64/66 → 66/66` | `+5.2%` (`$6.62 → $6.97`) | **Flat result:** no merge broke in either arm, and the seam check had nothing to fix (`0` repair rounds). The 2 misses without dowel were one agent's own logic bug, not drift between agents. Both PR descriptions named the new API, so every agent built to the same contract. |
| **`colinhacks/zod #6422`** *(Opus 5.5, 3 pairs)* | Isolated vs **`Notes + Seam`** | `2/3 →` **`3/3`** | `27/27 → 27/27` | `+5.0%` (`$3.24 → $3.41`) | Core changed the shared `$ZodTypeDiscriminable` type. Without dowel, 1 of 3 merges did not compile (6 type errors: 4 in core's own files, 2 in mini). Core cut its own `tsc` output to 20 lines and missed them. With dowel, the seam check sent classic a type error in 3/3 runs and mini a cast error in 2/3, and every merge compiled (`5` repair rounds). Small sample, and partly one agent's own bug: in that run, core's patch alone fails `tsc`. |
| **`colinhacks/zod #6479`** *(Opus 5.5, 3 pairs)* | Isolated vs **`Notes + Seam`** | `3/3 → 3/3` | `60/60 → 60/60` | `+1.6%` (`$2.00 → $2.04`) | **Flat result:** no merge broke in either arm, and the seam check had nothing to fix (`0` repair rounds). |

---

## 3. What We Killed (Negative Results That Shaped `dowel`)

- **Always-on / proactive prose lesson injection:** Across **18 real `sindresorhus/ky` PRs**, injecting prose lessons before tool calls added **`+15.8%` token cost** with **`0%` hidden-test lift** and **`0/9` review comments prevented**. We deleted proactive prose injection completely and replaced it with zero-idle-cost contract notes + deterministic `Stop`/CI enforcement.
- **LLM-rewritten memory extraction by default:** Replaced with **verbatim redacted storage** (preserving exact error lines, file paths, and user rules) because lossy LLM summarization discards the exact identifiers agents need.

---

## 4. Reproducing These Benchmarks

```bash
npm run build && npm test

# 5-trial Opus 5.5 DevSim benchmark
node evals/devsim/run.mjs --model opus --trials 5 --max-spend 20 --label devsim-dowel-opus-5trials

# 5-trial Sonnet DevSim benchmark
node evals/devsim/run.mjs --model sonnet --trials 5 --max-spend 15 --label devsim-dowel-sonnet-5trials

# Real OSS PR replays (ky, hono, cachelane, roadside-english, zod)
node swarm-bench/real.mjs swarm-bench/real/ky.json run opus 6 830 2 my-label isolated,seam
node swarm-bench/real.mjs swarm-bench/real/zod.json run opus 17 6471,6482 3 zod-r1 isolated,seam
# zod #6479 and #6422: the published runs ran in 4 batches (zod-r2, zod-r2b, zod-r2c) after a git error; one crashed trial was not scored
node swarm-bench/real.mjs swarm-bench/real/zod.json run opus 15 6479,6422 3 zod-r2 isolated,seam
```

---

## 5. v0.2.0 Measured Performance & Guardrail Benchmarks

Measured on 2026-12-11 on an Apple M4 Pro laptop (14 cores) with macOS, Node 24.20.0, and git 2.54. Other work kept the load average between 20 and 40 during the hook and swarm runs (8 to 12 during the audit run), so read the p90 column as an upper bound. Medians and p90s are nearest-rank over n runs. "npm" is the published CLI (`dist/cli/index.js`); "plugin" is the Claude Code plugin's single-file bundle (`plugin/dist/cli.mjs`).

### Hook and Stop latency

Rerun with `npm run build && npm run build:plugin && node evals/perf/run.mjs [files]`. The script builds a scratch repo of 20,000 two-line TypeScript files in folders of 100, with one `regex_forbid` check, and times each hook the way Claude Code runs it: a new `node` process that reads one JSON payload on stdin. For `Stop`, the session has changed 8 files (5 edited, 3 new).

| Probe | n | Median | p90 | Floor |
| :--- | ---: | ---: | ---: | :--- |
| `node -e 0` | 21 | 30 ms | 34 ms | |
| `git status` alone, fresh clone, 8 files changed | 7 | 165 ms | 228 ms | |
| npm: `PreToolUse` (Read) | 21 | 60 ms | 61 ms | 35 ms CLI load |
| npm: `PostToolUse` (Edit, one regex rule) | 21 | 62 ms | 70 ms | 35 ms CLI load |
| npm: `Stop`, warm | 11 | 111 ms | 115 ms | 35 ms CLI load |
| npm: first `Stop` in a fresh clone | 7 | 280 ms | 293 ms | 35 ms CLI load |
| plugin: `PreToolUse` (Read) | 21 | 64 ms | 65 ms | 65 ms CLI load |
| plugin: `PostToolUse` (Edit, one regex rule) | 21 | 70 ms | 79 ms | 65 ms CLI load |
| plugin: `Stop`, warm | 11 | 116 ms | 173 ms | 65 ms CLI load |
| plugin: first `Stop` in a fresh clone | 7 | 233 ms | 259 ms | 65 ms CLI load |

What limits each row:

- **Hooks.** Starting Node and loading the CLI is most of the cost. The plugin bundle loads in 65 ms, so its `PreToolUse` is almost all load.
- **Warm `Stop`.** `Stop` finds the session's changed files with one `git status` and runs the rules on those 8 files only. Most of the gap between a hook and a warm `Stop` is that `git status` over 20,000 files.
- **First `Stop` in a fresh clone.** On its first status after a clone, git rehashes files whose index entries are too new to trust. dowel lets git write the refreshed index back, so a checkout pays this once. Running status without git's optional index lock would pay it on every `Stop`, about 300 ms each on this repo.
- **Spread.** The plugin's warm `Stop` p90 of 173 ms is one slow run out of 11 under load.

### Concurrent swarm joins

The same script runs 20 trials. Each starts 8 `dowel swarm join --shared-state` processes at once against one swarm of plain directories, then counts the lanes in the swarm's `roster.d/`. **20 of 20 trials kept all 8 lanes.** Each lane writes its own roster file, so concurrent joins never overwrite each other. Limit: one machine and a local disk; a network filesystem is untested.

### `dowel audit` on 22 public repos

Rerun with `npm run build && node evals/audit-corpus/run.mjs [cache dir] [runs]`. The script fetches each repo at a pinned commit (depth 1), runs `dowel audit --json` 5 times per repo, and prints every broken path and rule candidate with its source line for hand labelling. The repos are Roo-Code, anthropic-sdk-typescript, ruff, biome, goose, cal.com, fresh, excalidraw, sentry-javascript, langchainjs, mastra, the MCP typescript-sdk, openai-agents-js, openai-agents-python, payload, pydantic-ai, opencode, tldraw, trigger.dev, trpc, vercel/ai, and astro.

| Repo | Finding | Source line | Label |
| :--- | :--- | :--- | :--- |
| `calcom/cal.com` | Broken path `packages/features/ee/workflows/lib/constants.ts` | ``Workflow constants: `packages/features/ee/workflows/lib/constants.ts` `` | Real: there is no `packages/features/ee/` at that commit |
| `langchain-ai/langchainjs` | Broken path `libs/langchain-standard-tests/` | The `@langchain/standard-tests` row of the package table | Real: the package lives in `internal/standard-tests/` |
| `langchain-ai/langchainjs` | Broken path `.oxlintrc.json` | ``Lint rules are defined in `.oxlintrc.json`.`` | Real: the file is `.oxlintrc.jsonc` |
| `calcom/cal.com` | Candidate `no-as-any` (`ast_forbid_node`, tests excluded) | ``Never use `as any` - use proper type-safe solutions instead`` | Matches the rule |
| `sst/opencode` | Candidate `no-any` (`ast_forbid_node`, tests excluded) | ``Avoid using the `any` type`` | Matches the rule |

**Precision: broken paths 3 of 3, rule candidates 2 of 2. Latency: n=110 (22 repos × 5 runs), median 89 ms, p90 113 ms, slowest 259 ms.** The 10 slowest runs, 208 to 259 ms, are cal.com and opencode, the two repos whose candidate the audit measures against the tree at HEAD. The p90 sample falls just below them, so one more slow run would move it to about 210 ms.

Payload's ``Avoid `as any` and `as unknown as X`, including in tests. Fix the types, or comment why the cast is needed.`` drafts no candidate. Its second sentence allows a cast with a comment, and an AST check cannot judge the comment. The same holds for `unless`, `except when`, and `only if` anywhere in a rule's paragraph or list item.

Disclosure: the path filters and candidate rules were tuned on this same corpus. A first draft flagged 27 broken paths (3 real) and 6 candidates (2 matching their rule). The false ones were example paths ("such as `src/foo.ts`"), `...` placeholders, glob patterns, bare file names, and rules scoped to one part of the repo. So 3 of 3 and 2 of 2 are precision on the data the filters were tuned on, with a small denominator; expect lower on repos the audit has not seen. Recall was not measured.

### Shell bypass corpus

Rerun with `npx vitest run tests/shell-effects.test.ts -t "every shell route"`. The corpus is 24 commands that rewrite a file with an open denial and leave the violation in place: redirect, append, `tee`, `sed -i`, `perl -i`, `cp`, `mv`, inline Python and Node, `cd` then redirect, a variable path, `git apply`, `patch`, `dd`, a heredoc, Python and Node script files, `git checkout` and `git restore` from another branch, `awk -i inplace`, `/bin/cp`, a subshell, `xargs`, and `find -exec`.

**`PostToolUse` holds all 24** (exit 2, recorded as a `shell-workaround` denial). After a shell command it compares each denied file with the sha256 pinned at the denial and re-runs the rule on the files that changed. The static check in `PreToolUse` blocks the simpler routes (redirects, `tee`, `sed -i`, `cp`, `mv`, and similar) before they run; the rest are caught after they run, so the file stays rewritten and the agent is told to fix it. Limits: the corpus is self-authored, not exhaustive. The `awk` route is skipped where `awk` has no `-i inplace`. A command that rewrites a denied file and removes the violation passes, by design.
