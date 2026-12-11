import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import type { HotBlackboardNote } from "../core/store.js";

/** `dowel note` and `dowel swarm`: the commands an agent of a multi-checkout swarm runs. */
export function registerSwarmCommands(program: Command): void {
  program
    .command("note")
    .description("Swarm runs: post a note to the shared blackboard ($CTX_BLACKBOARD or active worktree swarm) for the other agents")
    .argument("<fact>", "What the other agents need to know, with exact names and units")
    .option("-k, --kind <kind>", "claim | interface_change | pitfall | handoff", "interface_change")
    .option("-r, --repo <path>", "Repository or worktree path", ".")
    .action(async (fact: string, opts) => {
      const { loadConfig } = await import("../core/config.js");
      const { FileHotBlackboard } = await import("../core/store.js");
      const { resolveSwarmContext } = await import("../core/worktree-swarm.js");
      const repoRoot = path.resolve(opts.repo);
      const swarmCtx = resolveSwarmContext(repoRoot);
      const file = swarmCtx.blackboardPath;
      if (!file) throw new Error("No active swarm found (set CTX_BLACKBOARD or run `dowel swarm join`).");
      if (!["claim", "interface_change", "pitfall", "handoff"].includes(opts.kind)) throw new Error(`Unknown kind: ${opts.kind}`);
      const ttlMs = loadConfig(repoRoot).storage.hot_blackboard.default_ttl_minutes * 60_000;
      const note = await new FileHotBlackboard(file).publish({
        swarmRun: swarmCtx.swarmId ?? path.basename(file),
        author: swarmCtx.agent ?? "unknown",
        paths: [],
        kind: opts.kind as HotBlackboardNote["kind"],
        fact,
        expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      });
      console.log(`Posted note ${note.seq} to the other agents.`);
    });

  const swarmCmd = program
    .command("swarm")
    .description("Manage live multi-worktree agent swarms sharing a blackboard and seam checks");

  swarmCmd
    .command("join")
    .description("Register this worktree or plain directory into a shared swarm")
    .requiredOption("-n, --name <swarmId>", "Shared swarm name (same across participating agents)")
    .requiredOption("-a, --agent <role>", "This agent's role name (e.g. api, core, ui)")
    .option("-o, --owns <paths...>", "Owned file or directory prefixes for seam error routing (default: the files this checkout changes)")
    .option("--shared-state <dir>", "Optional shared directory for worktree-free swarms (SwarmPane, Glassmux, separate clones)")
    .option("-r, --repo <path>", "Worktree or workspace path", ".")
    .action(async (opts) => {
      const { findMissingIgnoredEnvFiles, formatMissingEnvNotice, joinWorktreeSwarm } = await import("../core/worktree-swarm.js");
      const { readRoster } = await import("../core/seam.js");
      const binding = joinWorktreeSwarm({
        repoRoot: opts.repo,
        swarmId: opts.name,
        agent: opts.agent,
        owns: opts.owns ?? [],
        sharedStateDir: opts.sharedState,
      });
      const agents = Object.keys(readRoster(binding.rosterPath).agents);
      console.log(`Joined swarm "${binding.swarmId}" as agent "${binding.agent}".`);
      console.log(`  Owns       : ${binding.owns.join(", ") || "the files this checkout changes"}`);
      console.log(`  Agents     : ${agents.length} (${agents.join(", ")})`);
      console.log(`  Blackboard : ${binding.blackboardPath}`);
      console.log(`  Roster     : ${binding.rosterPath}`);
      const envNotice = formatMissingEnvNotice(findMissingIgnoredEnvFiles(path.resolve(opts.repo)));
      if (envNotice) console.log(envNotice);
    });

  swarmCmd
    .command("spawn")
    .description("Create a disk-light git worktree (symlinked node_modules/.venv) and auto-join the swarm")
    .argument("<agent>", "Agent role name (e.g. api, data, ui)")
    .requiredOption("-n, --name <swarmId>", "Shared swarm name")
    .option("-o, --owns <paths...>", "Owned file or directory prefixes (default: the files the worktree changes)")
    .option("-b, --branch <branch>", "Branch name (default: swarm/<name>/<agent>)")
    .option("--dir <worktreePath>", "Target directory for the new worktree")
    .option("-r, --repo <path>", "Main repository path", ".")
    .action(async (agent: string, opts) => {
      const { formatMissingEnvNotice, spawnDiskLightWorktree } = await import("../core/worktree-swarm.js");
      const res = spawnDiskLightWorktree({
        repoRoot: opts.repo,
        swarmId: opts.name,
        agent,
        owns: opts.owns ?? [],
        branch: opts.branch,
        worktreePath: opts.dir,
      });
      console.log(`Spawned disk-light worktree for "${agent}" at ${res.worktreePath} (branch ${res.branch})`);
      console.log(`  Symlinked deps : ${res.linkedDeps.join(", ") || "none"}`);
      console.log(`  Blackboard     : ${res.binding.blackboardPath}`);
      const envNotice = formatMissingEnvNotice(res.missingEnvFiles);
      if (envNotice) console.log(envNotice);
    });

  swarmCmd
    .command("status")
    .description("Show active worktree swarm binding, sibling git worktrees, and live notes")
    .option("-r, --repo <path>", "Worktree path", ".")
    .action(async (opts) => {
      const { discoverGitWorktrees, loadActiveSwarmBinding } = await import("../core/worktree-swarm.js");
      const repoRoot = path.resolve(opts.repo);
      const binding = loadActiveSwarmBinding(repoRoot);
      const worktrees = discoverGitWorktrees(repoRoot);
      console.log(`Git Worktrees (${worktrees.length}):`);
      for (const wt of worktrees) console.log(`  - ${wt.path} (${wt.branch ?? "detached"})`);
      if (!binding) {
        console.log("Active Swarm: none (run `dowel swarm join --name <id> --agent <role> --owns <paths...>`).");
        return;
      }
      const notes = fs.existsSync(binding.blackboardPath)
        ? fs.readFileSync(binding.blackboardPath, "utf8").split("\n").filter(Boolean)
        : [];
      console.log(`Active Swarm: ${binding.swarmId} (agent=${binding.agent}, owns=${binding.owns.join(", ")})`);
      console.log(`  Notes posted: ${notes.length}`);
    });

  swarmCmd
    .command("leave")
    .description("Detach this worktree from its active swarm")
    .option("-r, --repo <path>", "Worktree path", ".")
    .action(async (opts) => {
      const { leaveWorktreeSwarm } = await import("../core/worktree-swarm.js");
      const removed = leaveWorktreeSwarm(opts.repo);
      console.log(removed ? "Left active worktree swarm." : "No active swarm binding in this worktree.");
    });
}
