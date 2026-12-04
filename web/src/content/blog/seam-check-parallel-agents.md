---
title: "Two agents pass their own typecheck. The merge still breaks."
description: "Why parallel coding agents produce code that compiles in every worktree and fails once merged, and how dowel's seam check catches it before an agent finishes."
date: 2026-12-01
imageAlt: "dowel blocks the api agent with TS2339 and the data agent's new Order type attached, exit code 2"
---

Run two coding agents in parallel on one repo and you will eventually see this: both agents finish, both say the typecheck passes, and the merge does not compile.

Nobody did anything wrong. Each agent checked the code it could see. The break lives in the seam between their work, and no single worktree contains both sides of it.

## A small example

Two agents work in separate Git worktrees.

- The **data** agent owns `src/types/`. It renames `Order.amount` to `amountCents`, because money should be stored in integer cents.
- The **api** agent owns `src/api/`. At the same time, it writes a new function:

```ts
export function refundTotal(order: Order) {
  return order.amount;
}
```

In the data worktree, nothing reads `order.amount`, so `tsc` exits 0. In the api worktree, `Order` still has `amount`, so `tsc` also exits 0. Merge the two branches and you get:

```text
src/api/refund.ts(4,16): error TS2339: Property 'amount' does not exist on type 'Order'.
```

The usual fixes are social: tell the agents about each other, write a shared plan, or have one agent review the other. They help, but they depend on an agent reading and acting on prose. Our own measurements say that is not reliable (see [why we deleted always-on prose memory](../why-we-deleted-always-on-prose-memory/)).

## Check the merge before anyone finishes

dowel's seam check does the merge early, in a scratch copy, at the moment an agent tries to finish.

1. Each agent is given the folders it owns, for example with `dowel swarm spawn api --name sprint --owns src/api/`.
2. The first time an agent stops, Claude Code runs dowel's `Stop` hook. dowel publishes a snapshot of that agent's owned files and waits for the other agents' snapshots, up to `seam_wait_seconds` (300 by default). If they do not arrive in time, the agent finishes without a seam check.
3. dowel copies the agent's checkout to a temporary directory, lays the other agents' snapshots on top, and runs the check command you configured, such as `npx tsc --noEmit --pretty false`.
4. It parses the errors and keeps only the ones in files this agent owns. For each one, it attaches the lines the other agent actually wrote.

This is the real output the api agent receives in the example above:

```text
[dowel] The work of all agents was merged and typechecked, and it does not compile in your files. Fix only the errors below, in your own files, so they match what the other agents actually wrote (shown under each error). Change nothing else. This is your one repair round.

src/api/refund.ts(4): error TS2339: Property 'amount' does not exist on type 'Order'.
  src/types/order.ts (owned by the data agent) currently reads:
    1 | export interface Order {
    2 |   id: string;
    3 |   amountCents: number;
    4 | }
```

The hook exits with code `2`, which tells Claude Code to keep the agent working. The data agent's own files compile, so its `Stop` goes through with exit code `0`. The api agent changes one line to `order.amountCents`, and the merged copy compiles.

## Why only the owner hears about it

If both agents got the error, both might "fix" it, and you would get the rename undone in one place and applied twice in another. Routing errors by ownership means each agent only touches its own files, against what the other agent really wrote, not what it said it would write.

dowel also limits this to one repair round per agent. A seam check that could hold an agent forever would be worse than no check.

## What it costs

A clean seam check runs your compiler, not a model, so it spends no tokens. In our DevSim benchmark with Claude Opus 5.5, three agents built a feature in parallel across 5 paired trials. Without dowel, the merge typechecked in 2/5 trials. With dowel, it typechecked in 5/5. Mean cost per sprint went from $1.06 to $1.17, and the parallel stage took longer (80.4s to 96.2s) because agents wait for each other's snapshots. The [benchmarks page](../../benchmarks/) has every number, including the ones that did not go our way.

## Try it

Set the check command in `.context/config.yaml`:

```yaml
swarm:
  seam_check_command: "npx --no-install tsc --noEmit --pretty false"
```

Then spawn one worktree per agent and start Claude Code in each. The [use cases page](../../use-cases/#parallel) walks through the setup, and the [guardrails reference](../../guardrails/#seam-check) lists the supported checkers: `tsc`, `mypy`, `pyright`, `ruff` and Python tracebacks.
