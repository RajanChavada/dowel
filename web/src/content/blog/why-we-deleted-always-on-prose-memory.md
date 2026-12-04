---
title: "Why we deleted always-on prose memory"
description: "dowel used to inject written lessons into every coding agent session. Across 18 real pull requests it added 15.8% to token cost and made no difference to hidden tests, so we removed it."
date: 2026-12-02
imageAlt: "Always-on prose memory across 18 real pull requests: +15.8% token cost, 0% hidden-test lift, 0 of 9 review comments prevented"
---

An early version of dowel was a memory layer. It collected lessons from past agent sessions, for example "use the redacting logger in `src/auth`", and injected the relevant ones into the agent's context before each tool call. The agent would always have the team's knowledge in front of it.

We measured it, and then we deleted it. This post explains what we measured and what replaced it.

## The test

We replayed 18 real pull requests from the open-source `sindresorhus/ky` repository. For each one, a coding agent started from the commit before the PR and tried to build the same change. Hidden tests from the real PR decided whether it worked. Every PR ran twice: once with the injected lessons and once without.

We also counted review comments. If a human reviewer had flagged a problem on the real PR, did the lessons stop the agent from making the same mistake?

## The result

| What we measured | Result |
| --- | --- |
| Token cost | +15.8% |
| Hidden-test lift | 0% |
| Review comments prevented | 0/9 |

Across the 18 pull requests, the lessons added 15.8% to token cost and changed nothing we could measure. The agents already read the code around the file they were editing. A paragraph of advice on top of that mostly repeated what the code already said.

We saw a second warning sign when agents worked in parallel. In a replay of real `ky` PRs with Claude Haiku 5.5, sharing notes between agents without any check made the merged typecheck worse: 15/15 passing in isolation fell to 10/15 with notes alone. Advice without a check can make things worse.

## What replaced it

We kept the parts that change outcomes and dropped the parts that only add context.

- **Notes only when an interface changes.** An agent posts `dowel note "Order.amount is now amountCents"` when it changes something other agents depend on. The note reaches the other agents on their next tool call. If an agent posts several changes, the others get only its latest one. When nothing changes, nothing is injected.
- **Checks instead of advice.** A lesson that matters becomes a deterministic rule in `.context/checks/`. In Claude Code, dowel enforces it when the agent edits a file and again when it tries to finish. The seam check merges the agents' work in a scratch copy and blocks an agent whose files break the build. The test guard blocks an agent that skips or deletes tests.
- **Verbatim history, not summaries.** We stopped asking a model to rewrite session history into lessons. Summaries lose the exact error lines, file paths and rules that an agent needs. dowel now stores the original text, with secrets removed locally.

With the seam check added, the same Haiku replay went to 15/15 on typecheck, and hidden tests went from 44.6% to 76.3%.

## The rule we took from it

If an agent needs to know something, check it. If it cannot be checked, measure whether telling the agent helps before paying for it on every turn.

Every number in this post is in the [benchmark report](https://github.com/RajanChavada/dowel/blob/main/docs/BENCHMARKS.md), with the raw scorecards committed in the repo. The [benchmarks page](../../benchmarks/#killed) has the full tables.
