import fs from "node:fs";
import path from "node:path";
import { CONTEXT_DIR_NAME, getContextDir } from "./config.js";
import { git, ignoredEnvFiles, resolveHeadSha } from "./git.js";
import { joinRoster } from "./seam.js";

export interface ActiveSwarmBinding {
  swarmId: string;
  agent: string;
  /** Empty when the agent joined without `--owns`: the seam check then treats the files it changed as its own. */
  owns: string[];
  blackboardPath: string;
  rosterPath: string;
  worktreePath: string;
  startedAt: string;
  /** HEAD when this checkout joined; null outside git or on an unborn HEAD. Absent from bindings written before it was recorded. */
  baseSha?: string | null;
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
    const out = git(repoRoot, ["rev-parse", "--git-common-dir"]).trim();
    const resolved = path.resolve(repoRoot, out);
    return fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
  } catch {
    return path.join(path.resolve(repoRoot), ".git");
  }
}

/** Lists all git worktrees belonging to this repository via `git worktree list --porcelain`. */
export function discoverGitWorktrees(repoRoot: string): GitWorktreeEntry[] {
  try {
    const out = git(repoRoot, ["worktree", "list", "--porcelain"]);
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
 * and ignores it in the repo's `info/exclude` so it never shows up as a change to commit.
 */
export function joinWorktreeSwarm(options: {
  repoRoot: string;
  swarmId: string;
  agent: string;
  owns?: string[];
  sharedStateDir?: string;
}): ActiveSwarmBinding {
  const absRoot = path.resolve(options.repoRoot);
  const owns = options.owns ?? [];
  const safeId = options.swarmId.replace(/[^a-zA-Z0-9._-]+/g, "_");
  const swarmDir = options.sharedStateDir
    ? path.resolve(options.sharedStateDir, safeId)
    : path.join(resolveGitCommonDir(absRoot), "ctx-swarm", safeId);
  fs.mkdirSync(swarmDir, { recursive: true });

  const blackboardPath = path.join(swarmDir, "blackboard.jsonl");
  const rosterPath = path.join(swarmDir, "roster.json");
  joinRoster(rosterPath, options.agent, owns);

  if (!fs.existsSync(blackboardPath)) {
    fs.writeFileSync(blackboardPath, "", "utf8");
  }

  const binding: ActiveSwarmBinding = {
    swarmId: options.swarmId,
    agent: options.agent,
    owns,
    blackboardPath,
    rosterPath,
    worktreePath: absRoot,
    startedAt: new Date().toISOString(),
    baseSha: resolveHeadSha(absRoot),
  };

  const bindingPath = getSwarmBindingPath(absRoot);
  fs.mkdirSync(path.dirname(bindingPath), { recursive: true });
  fs.writeFileSync(bindingPath, JSON.stringify(binding, null, 2) + "\n", "utf8");
  excludeFromGit(absRoot);
  return binding;
}

/** Every binding file at any depth, as one pattern, so no folder name is ever read as a glob. */
const BINDING_EXCLUDE = `**/${CONTEXT_DIR_NAME}/${BINDING_FILENAME}`;

/** Lists the binding files once in the repo's `info/exclude` (shared by all its worktrees). Does nothing outside git. */
function excludeFromGit(repoRoot: string): void {
  let exclude: string;
  try {
    exclude = git(repoRoot, ["rev-parse", "--git-path", "info/exclude"]).trim();
  } catch {
    return;
  }
  const excludePath = path.resolve(fs.realpathSync(repoRoot), exclude);
  const current = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
  if (current.split(/\r?\n/).includes(BINDING_EXCLUDE)) return;
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  fs.appendFileSync(excludePath, `${current && !current.endsWith("\n") ? "\n" : ""}${BINDING_EXCLUDE}\n`, "utf8");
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

const realPath = (p: string): string => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p));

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
  owns?: string[];
  worktreePath?: string;
  branch?: string;
}): { binding: ActiveSwarmBinding; worktreePath: string; branch: string; linkedDeps: string[]; missingEnvFiles: string[] } {
  const absRoot = realPath(options.repoRoot);
  const safeSwarm = options.swarmId.replace(/[^a-zA-Z0-9._-]+/g, "-");
  const safeAgent = options.agent.replace(/[^a-zA-Z0-9._-]+/g, "-");
  const branch = options.branch ?? `swarm/${safeSwarm}/${safeAgent}`;
  const targetDir = path.resolve(
    options.worktreePath ?? path.join(path.dirname(absRoot), `${path.basename(absRoot)}-${safeSwarm}-${safeAgent}`),
  );

  git(absRoot, ["worktree", "add", "-b", branch, targetDir, "HEAD"]);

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

  return { binding, worktreePath: targetDir, branch, linkedDeps, missingEnvFiles: findMissingIgnoredEnvFiles(targetDir) };
}

/**
 * The git-ignored `.env` and `.env.*` files of the main checkout that the checkout holding `dir` lacks, as sorted
 * names relative to its root. Only names are listed and only existence is checked: no env file is ever opened. Files
 * inside a folder git ignores whole (`node_modules/`, `dist/`) are left out. Empty for the main checkout and outside git.
 */
export function findMissingIgnoredEnvFiles(dir: string): string[] {
  let laneRoot: string;
  try {
    laneRoot = git(dir, ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    return [];
  }
  const main = discoverGitWorktrees(laneRoot)[0]?.path;
  if (!main || realPath(main) === realPath(laneRoot)) return [];
  return ignoredEnvFiles(main).filter((f) => !fs.existsSync(path.join(laneRoot, f)));
}

/** One line naming the env files a lane lacks, or null when it lacks none. */
export function formatMissingEnvNotice(missing: string[]): string | null {
  return missing.length === 0
    ? null
    : `The lane lacks ignored env files the main checkout has: ${missing.join(", ")}. dowel never copies or links them.`;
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
  /** HEAD when this checkout joined, from its binding. */
  baseSha?: string | null;
} {
  const binding = loadActiveSwarmBinding(repoRoot);
  return {
    blackboardPath: process.env.CTX_BLACKBOARD || binding?.blackboardPath,
    rosterPath: process.env.CTX_SWARM_ROSTER || binding?.rosterPath,
    agent: process.env.CTX_AGENT || binding?.agent,
    swarmId: binding?.swarmId,
    baseSha: binding?.baseSha,
  };
}
