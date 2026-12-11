# dowel Claude Code plugin

Blocks an edit that breaks one of your repo's deterministic rules (`.context/checks/`), holds the stop once so the agent fixes a violation (never in a loop), and in a swarm proves the agents' combined work fits together before they finish. Also exposes dowel's MCP tools.

## Install

```
/plugin marketplace add RajanChavada/dowel
/plugin install dowel@dowel
```

Nothing else to install. The plugin runs its own bundled CLI (`dist/cli.mjs`) with the `node` (22.5 or later) that Claude Code finds on your `PATH`.

Use the plugin or `dowel init` in a repo, not both: each wires the same hooks, so every hook would run twice.

## What it wires

- `PreToolUse` (Edit, Write, MultiEdit, Read, Bash): delivers a teammate's swarm note once, blocks a shell write to a file with an open denial, and blocks a `git stash` that writes the shared stash stack from a linked worktree. Outside a swarm it injects nothing.
- `PostToolUse` (Edit, Write, MultiEdit, Bash): runs the checks scoped to the edited file and exits 2 with `DENIED [...]` on a violation. After a Bash command, it re-checks this session's denied files whose bytes changed and holds the command if the violation is still there.
- `Stop`: runs the checks on the files this session changed, holds once if a check, `.context/config.yaml`, or a hook file changed during the session, then runs the swarm seam check and the test-count guard. When it lets the agent finish without full proof, it prints a `systemMessage` starting `[dowel] Finished without full proof`. Timeout 900 s.

Checks with `severity: warning` record an observed event instead of blocking.
- MCP server `dowel` over stdio, rooted at the project directory.
- `/dowel:dowel-team` and the `dowel-swarm` skill.

## AST rules and typescript

The bundle leaves `typescript` out (it alone is over the 5 MiB plugin file limit). AST rules load the project's own `typescript`. In a repo without it, hooks still enforce every other rule and report the AST rules they skipped on stderr and in `CTX_HOOK_LOG`. `dowel check` in CI fails instead of skipping.

## Rebuild

`dist/cli.mjs` is committed build output. From the repo root:

```
npm run build:plugin
git diff --exit-code plugin/dist
```
