---
name: dowel-swarm
description: Coordinate parallel coding agents using dowel's owner-authority blackboard, disk-light worktrees, shadow-merge seam checks, and Baton test-count guards.
---

# Dowel Parallel Agent Workflow

When working in a parallel swarm managed by `dowel`:

1. **Owner-Authority Protocol:** Only the owner of a directory decides its exported names, types, and signatures.
2. **Publish Once:** Run `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" note "<exact exported names, types, import paths>"` as soon as you define a contract peers will call. Same-author `interface_change` notes automatically collapse to the latest update.
3. **Zero Idle Bloat:** Nothing is injected unless a peer posts a note.
4. **Finish-Line Seam Check & Test Guard:** When you stop, `dowel` automatically shadow-merges peers' owned paths, runs your configured compiler/smoke check (`tsc`, `mypy`, `pyright`, Python tracebacks), routes only errors in *your* files back with peer snippets for one repair round, and verifies no tests were deleted or skipped.
