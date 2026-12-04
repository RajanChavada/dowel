# swarm-bench

Measures whether shared notes (`ctx note`, delivery on tool calls, hold at finish) help parallel agents whose work has to fit together.

## Two benchmarks

- `run.mjs`: three agents build a 3-file toy tool. Fast and cheap, good for checking the mechanism.
- `real.mjs`: one real multi-file PR is split across three agents by path ownership.

## real.mjs

```bash
npm run build
node swarm-bench/real.mjs swarm-bench/real/ky.json oracle          # once per config, no agents
node swarm-bench/real.mjs swarm-bench/real/ky.json run haiku 1 842  # smoke: one PR, $1 cap
node swarm-bench/real.mjs swarm-bench/real/ky.json run sonnet 3     # every PR in the config, $3 cap
node swarm-bench/real.mjs swarm-bench/real/ky.json run haiku 0.6 830 5 r5-830  # 5 paired runs of one PR
```

Arguments after `run`: model, spend cap in dollars, PR ids (or `all`), runs per PR, a label, and the arms (default `isolated,shared`; `seam` adds the seam typecheck and needs `seamCheck` in the config). Each call writes `results-<model>-<label>.json`, so calls on different PRs can run side by side.

- **oracle:** typechecks the base and merge commits and runs the PR's own tests on both, to find the tests that fail before the PR and pass after it.
- **run:** per PR, both arms at once. Each agent gets its own export of the base commit with no `.git`.
- **Scoring:** agent patches are merged with git, the merged tree is build-checked, then the PR's tests are overlaid and run.
- **Spend cap:** the six agents of a PR share what is left of the cap, so a round cannot exceed it.

## Config

A JSON file. `swarm-bench/real/ky.json` is the reference.

- `repo`, `outDir`: absolute, or relative to this repo's root. Clone repos under `bench/` (gitignored). `tmpDir` is optional and defaults to the system temp folder. Everything a run writes goes under `outDir` and `tmpDir`.
- `deps`: `split` to install through an existing split manifest, or `nodeModules` plus `copies` to clone directories from an installed checkout.
- `buildCheck`, `testRoot`, `testCommand`, `reporter`: how to build and run tests.
- `testPathPattern`: test files. Agent edits to them are dropped before the merge.
- `roles`: which paths each agent owns. A PR can override it.
- `agentHint`: optional text added to every agent's task in both arms.

## Private repos

Keep the config outside this repo and point `outDir` and `tmpDir` outside it too. The oracle file is written next to the config.
