---
title: "How to use dowel with Claude Code, Codex, and Cursor"
description: "Set up dowel's hooks, MCP tools, and checks for Claude Code, Codex CLI, and Cursor, and see exactly which guardrails each agent gets automatically."
date: 2026-12-03
imageAlt: "Claude Code hooks can block a finish. Codex CLI hooks have been tested with sample events. Cursor and Hermes can use MCP tools."
---

Any coding agent with a shell can run dowel. In v0.2.0, `dowel init` sets up hooks for Claude Code and Codex CLI. Cursor connects through MCP. Here's how to set up each tool and which checks to run before you merge.

## Install once

dowel needs Node.js 22.5 or newer.

```bash
npm install -g https://github.com/RajanChavada/dowel/releases/download/v0.2.0/rajanc-dowel-0.2.0.tgz
```

The command above installs v0.2.0 directly from the GitHub release.

## Claude Code

From the root of your project, run:

```bash
dowel init --ci
```

This writes dowel's hooks to `.claude/settings.json`, the `dowel` MCP server to `.mcp.json`, and your project settings to `.context/`. The `--ci` flag also adds `.github/workflows/dowel-gate.yml`, which runs `dowel check` on pull requests. Leave it off if you do not want the workflow.

Claude Code then runs dowel at three points:

- **Before a tool call** (`PreToolUse`): delivers new notes from other agents, and blocks shell writes to a file that has an open denial.
- **After an edit** (`PostToolUse`): checks the file that `Edit`, `Write` or `MultiEdit` changed against your repo rules.
- **When the agent tries to finish** (`Stop`): runs the repo rules, the seam check, and the test guard. If any of them fail, the hook exits with code `2` and the agent keeps working. A `Stop` that comes right after a block goes through, and the seam check runs once per agent, so an agent is held for one repair round, not in a loop.

You can also load dowel as a Claude Code plugin with `claude --plugin-dir /path/to/dowel/plugin` pointing at a source checkout. Use one setup per repo so the hooks run once.

## Codex CLI

```bash
dowel init
codex mcp add dowel -- dowel mcp --repo .
```

Restart Codex in the repo. It now has dowel's seven MCP tools, such as `context_check` to run your repo rules on a file and `context_pull` to read the rules and lessons for a path.

When dowel detects Codex or finds a `.codex/` directory, it writes `.codex/hooks.json`. Review the hooks in `/hooks`. Codex loads them once you trust them. We tested Bash, `apply_patch`, and Stop with sample events. We have yet to verify blocking in a live Codex session. Run these checks before merging.

```bash
dowel check
dowel guard
```

`dowel check` runs your repo rules. `dowel guard` re-runs your pinned test command and fails if fewer tests pass or more are skipped than last time. Both exit with code `1` on failure, so they work in CI. After a session, `dowel capture --agent codex` stores the transcript locally, with secrets removed.

## Cursor

```bash
mkdir -p .cursor
dowel init
```

Creating `.cursor/` first makes `dowel init` write `.cursor/mcp.json`, even on a machine where Cursor is new. Check that it contains:

```json
{
  "mcpServers": {
    "dowel": {
      "command": "dowel",
      "args": ["mcp", "--repo", "."]
    }
  }
}
```

Reload the workspace and turn the server on in Cursor's MCP settings. Run `dowel check` and `dowel guard` at handoff or in CI. Capture sessions with `dowel capture --agent cursor`.

## What each agent gets

| Agent | Automatic hooks | MCP tools | Transcript capture | Parallel worktrees |
| --- | --- | --- | --- | --- |
| Claude Code | Before tool calls, after edits, at Stop | Yes | At Stop, or with the CLI | Hooks run the seam check |
| Codex CLI | Bash, `apply_patch`, and Stop after trust | Yes | `dowel capture --agent codex` | Tested with sample events |
| Cursor | No | Yes | `dowel capture --agent cursor` | Run checks yourself |
| Nous Hermes | No | Yes | No | Can post notes to an active swarm |

The seam check, which merges parallel agents' work before they finish, runs from the Claude Code `Stop` hook. If you run Codex or Cursor in parallel worktrees, use `dowel note` to share interface changes and run your typecheck on the merged branch.

## Running agents in parallel

From a committed Git checkout, give each agent its own worktree and the folders it owns:

```bash
dowel swarm spawn data --name sprint --owns src/types/
dowel swarm spawn api --name sprint --owns src/api/
```

If a tool such as Orca or Conductor already created the directories, run `dowel swarm join` in each one instead, with the same swarm name and shared-state directory:

```bash
dowel swarm join --name sprint --agent api --owns src/api/ --shared-state /tmp/dowel-sprint
```

Then set `swarm.seam_check_command` in `.context/config.yaml` and start your agents. The [seam check post](../seam-check-parallel-agents/) shows what happens when two of them disagree about a type.

## Next steps

- Try the [3-minute quickstart](../../quickstart/) to see the test guard block a skipped test.
- Read the [guardrails reference](../../guardrails/) for every setting.
- Browse the source on [GitHub](https://github.com/RajanChavada/dowel).
