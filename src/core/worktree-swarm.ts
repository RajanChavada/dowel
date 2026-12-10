import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { getContextDir } from "./config.js";
import { joinRoster } from "./seam.js";

export interface ActiveSwarmBinding {
  swarmId: string;
  agent: string;
  owns: string[];
  blackboardPath: string;
  rosterPath: string;
  worktreePath: string;
  startedAt: string;
}

export interface GitWorktreeEntry {
  path: string;
  head?: string;
  branch?: string;
}

const BINDING_FILENAME = "swarm.active.json";

export function getSwarmBindingPath(repoRoot: string): string {
  return path.join(getContextDir(repoRoot), BINDING_FILENAME);
}

/**
 * Resolves the shared git common dir across all worktrees of a repository.
 * Falls back to `<repoRoot>/.git` if not inside a git worktree.
 */
export function resolveGitCommonDir(repoRoot: string): string {
  try {
    const out = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const resolved = path.resolve(repoRoot, out);
    return fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
  } catch {
    return path.join(path.resolve(repoRoot), ".git");
  }
}

/** Lists all git worktrees belonging to this repository via `git worktree list --porcelain`. */
export function discoverGitWorktrees(repoRoot: string): GitWorktreeEntry[] {
  try {
    const out = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const entries: GitWorktreeEntry[] = [];
    let current: GitWorktreeEntry | null = null;
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) {
        if (current) entries.push(current);
        current = null;
        continue;
      }
      if (line.startsWith("worktree ")) {
        current = { path: line.slice("worktree ".length).trim() };
      } else if (current && line.startsWith("HEAD ")) {
        current.head = line.slice("HEAD ".length).trim();
      } else if (current && line.startsWith("branch ")) {
        current.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      }
    }
    if (current) entries.push(current);
    return entries;
  } catch {
    return [{ path: path.resolve(repoRoot) }];
  }
}

/**
 * Registers the current directory/worktree into a shared swarm.
 * - Default (git worktree mode): stores shared blackboard & roster under `<git-common-dir>/ctx-swarm/<swarmId>/`.
 * - Worktree-free mode (`sharedStateDir`): stores shared state in any user-chosen shared folder so tools
 *   not using `git worktree` (e.g., separate clones, SwarmPane, Glassmux, Orca, Graft) work identically.
 * Writes `.context/swarm.active.json` so `ctx note` and `ctx hook` work automatically with zero env vars,
 * and lists it in the repo's `info/exclude` so it never shows up as a change to commit.
 */
export function joinWorktreeSwarm(options: {
  repoRoot: string;
  swarmId: string;
  agent: string;
  owns: string[];
  sharedStateDir?: string;
}): ActiveSwarmBinding {
  const absRoot = path.resolve(options.repoRoot);
  const safeId = options.swarmId.replace(/[^a-zA-Z0-9._-]+/g, "_");
  const swarmDir = options.sharedStateDir
    ? path.resolve(options.sharedStateDir, safeId)
    : path.join(resolveGitCommonDir(absRoot), "ctx-swarm", safeId);
  fs.mkdirSync(swarmDir, { recursive: true });

  const blackboardPath = path.join(swarmDir, "blackboard.jsonl");
  const rosterPath = path.join(swarmDir, "roster.json");
  joinRoster(rosterPath, options.agent, options.owns);

  if (!fs.existsSync(blackboardPath)) {
    fs.writeFileSync(blackboardPath, "", "utf8");
  }

  const binding: ActiveSwarmBinding = {
    swarmId: options.swarmId,
    agent: options.agent,
    owns: options.owns,
    blackboardPath,
    rosterPath,
    worktreePath: absRoot,
    startedAt: new Date().toISOString(),
  };

  const bindingPath = getSwarmBindingPath(absRoot);
  fs.mkdirSync(path.dirname(bindingPath), { recursive: true });
  fs.writeFileSync(bindingPath, JSON.stringify(binding, null, 2) + "\n", "utf8");
  excludeFromGit(absRoot, bindingPath);
  return binding;
}

/** Lists `file` once in the repo's `info/exclude` (shared by all its worktrees). Does nothing outside git. */
function excludeFromGit(repoRoot: string, file: string): void {
  let top: string;
  let exclude: string;
  try {
    [top, exclude] = execFileSync("git", ["rev-parse", "--show-toplevel", "--git-path", "info/exclude"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split(/\r?\n/);
  } catch {
    return;
  }
  const rel = path.relative(top, fs.realpathSync(file)).split(path.sep).join("/");
  if (!rel || rel.startsWith("../")) return;
  const excludePath = path.resolve(fs.realpathSync(repoRoot), exclude);
  const current = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
  if (current.split(/\r?\n/).some((line) => line.trim() === rel)) return;
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  fs.appendFileSync(excludePath, `${current && !current.endsWith("\n") ? "\n" : ""}${rel}\n`, "utf8");
}

export function loadActiveSwarmBinding(repoRoot: string): ActiveSwarmBinding | null {
  const bindingPath = getSwarmBindingPath(repoRoot);
  if (!fs.existsSync(bindingPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(bindingPath, "utf8")) as ActiveSwarmBinding;
  } catch {
    return null;
  }
}

export function leaveWorktreeSwarm(repoRoot: string): boolean {
  const bindingPath = getSwarmBindingPath(repoRoot);
  if (!fs.existsSync(bindingPath)) return false;
  fs.unlinkSync(bindingPath);
  return true;
}

const SYMLINKED_DEP_DIRS = ["node_modules", ".venv", "venv"];

/**
 * Spawns a disk-light sibling git worktree for a swarm agent:
 * - creates `git worktree add -b <branch> <worktreePath> HEAD`
 * - symlinks heavy dependency directories (`node_modules`, `.venv`, `venv`) from the main repo (~0 MB extra disk)
 * - joins the worktree into the shared swarm automatically (`joinWorktreeSwarm`).
 */
export function spawnDiskLightWorktree(options: {
  repoRoot: string;
  swarmId: string;
  agent: string;
  owns: string[];
  worktreePath?: string;
  branch?: string;
}): { binding: ActiveSwarmBinding; worktreePath: string; branch: string; linkedDeps: string[] } {
  const absRoot = fs.existsSync(options.repoRoot) ? fs.realpathSync(options.repoRoot) : path.resolve(options.repoRoot);
  const safeSwarm = options.swarmId.replace(/[^a-zA-Z0-9._-]+/g, "-");
  const safeAgent = options.agent.replace(/[^a-zA-Z0-9._-]+/g, "-");
  const branch = options.branch ?? `swarm/${safeSwarm}/${safeAgent}`;
  const targetDir = path.resolve(
    options.worktreePath ?? path.join(path.dirname(absRoot), `${path.basename(absRoot)}-${safeSwarm}-${safeAgent}`),
  );

  execFileSync("git", ["worktree", "add", "-b", branch, targetDir, "HEAD"], {
    cwd: absRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  const linkedDeps: string[] = [];
  for (const dep of SYMLINKED_DEP_DIRS) {
    const src = path.join(absRoot, dep);
    const dst = path.join(targetDir, dep);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.symlinkSync(src, dst, "dir");
      linkedDeps.push(dep);
    }
  }

  const binding = joinWorktreeSwarm({
    repoRoot: targetDir,
    swarmId: options.swarmId,
    agent: options.agent,
    owns: options.owns,
  });

  return { binding, worktreePath: targetDir, branch, linkedDeps };
}

/**
 * Resolves live swarm runtime coordinates from env vars first (explicit harness/CI override),
 * falling back to `.context/swarm.active.json` (zero-config local git worktree usage).
 */
export function resolveSwarmContext(repoRoot: string): {
  blackboardPath?: string;
  rosterPath?: string;
  agent?: string;
  swarmId?: string;
} {
  const binding = loadActiveSwarmBinding(repoRoot);
  return {
    blackboardPath: process.env.CTX_BLACKBOARD || binding?.blackboardPath,
    rosterPath: process.env.CTX_SWARM_ROSTER || binding?.rosterPath,
    agent: process.env.CTX_AGENT || binding?.agent,
    swarmId: binding?.swarmId,
  };
}
