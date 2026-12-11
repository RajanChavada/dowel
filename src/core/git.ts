import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { isFile } from "./files.js";

export const FULL_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** Git's stdout; throws when git fails, with its stderr on the error. */
export function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
}

/** The commit HEAD points at; null outside git or on an unborn HEAD. */
export function resolveHeadSha(repoRoot: string): string | null {
  try {
    const sha = git(repoRoot, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).trim();
    return FULL_SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** A linked worktree's git dir is not its repository's common dir. False in a main worktree and outside git. */
export function isLinkedWorktree(cwd: string): boolean {
  try {
    const [gitDir, commonDir] = git(cwd, ["rev-parse", "--git-dir", "--git-common-dir"])
      .trim()
      .split("\n")
      .map((p) => fs.realpathSync(path.resolve(cwd, p)));
    return commonDir !== undefined && gitDir !== commonDir;
  } catch {
    return false;
  }
}

const ENV_PATHSPECS = ["--", ":(glob)**/.env", ":(glob)**/.env.*"];

/** The ignored `.env` and `.env.*` files of the checkout at `root`, by name, outside wholly ignored folders. Empty outside git. */
export function ignoredEnvFiles(root: string): string[] {
  try {
    // `--directory` lists a wholly ignored folder as `name/` instead of the files in it
    return lines(git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", ...ENV_PATHSPECS]))
      .filter((f) => !f.endsWith("/"))
      .sort();
  } catch {
    return [];
  }
}

/** The `.env` and `.env.*` files under `root` that git tracks or would commit, by repo-relative name. Null outside git. */
export function committableEnvFiles(root: string): Set<string> | null {
  try {
    return new Set(lines(git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", ...ENV_PATHSPECS])));
  } catch {
    return null;
  }
}

const lines = (z: string): string[] => z.split("\0").filter((f) => f !== "");

/**
 * Files under `repoRoot` that differ from `baseSha` (committed, staged or not) plus untracked, non-ignored ones,
 * as sorted posix paths relative to `repoRoot`. Only paths that are files on disk now, so deletions drop out.
 * With `baseSha` null, every tracked and untracked file counts as new. Null when git cannot answer:
 * outside a git worktree, or for a `baseSha` that is not a full commit id git knows.
 * One git process while HEAD is still at `baseSha`, since each spawn costs more than the work.
 */
export function changedFiles(repoRoot: string, baseSha: string | null): string[] | null {
  if (baseSha !== null && !FULL_SHA.test(baseSha)) return null;
  const prefix = worktreePrefix(repoRoot);
  if (prefix === null) return null;
  const listed = new Set<string>();
  try {
    // With git's optional index lock, status writes back the stat data it refreshed, so a fresh checkout pays its
    // racy-clean rehash once instead of on every Stop. Stop runs after the agent's turn, when the session holds no index lock.
    const status = git(repoRoot, [
      "status",
      "--porcelain=v2",
      "-z",
      "--branch",
      "--untracked-files=all",
      "--no-renames",
      "--ignore-submodules=all",
      "--",
      ".",
    ]);
    const { head, paths } = parseStatus(status);
    for (const p of paths) if (p.startsWith(prefix)) listed.add(p.slice(prefix.length));
    if (head !== baseSha) {
      const since =
        baseSha === null
          ? git(repoRoot, ["ls-files", "-z", "--cached"])
          : git(repoRoot, ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=d", "--relative", baseSha, "--"]);
      for (const p of since.split("\0")) listed.add(p);
    }
  } catch {
    return null;
  }
  return [...listed].filter((rel) => rel !== "" && isFile(path.join(repoRoot, rel))).sort();
}

/**
 * `repoRoot` below the top of the git worktree that holds it, as a path prefix ("" at the top, "pkg/app/" below),
 * because porcelain status paths are relative to that top. Null when no `.git` is found above it.
 */
function worktreePrefix(repoRoot: string): string | null {
  let start: string;
  try {
    start = fs.realpathSync.native(repoRoot);
  } catch {
    return null;
  }
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) {
      const rel = path.relative(dir, start).split(path.sep).join("/");
      return rel === "" ? "" : `${rel}/`;
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/** HEAD (null when unborn) and every path `git status --porcelain=v2 -z --branch` lists as changed or untracked. */
function parseStatus(out: string): { head: string | null; paths: string[] } {
  let head: string | null = null;
  const paths: string[] = [];
  const records = out.split("\0");
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record.startsWith("# branch.oid ")) {
      const oid = record.slice("# branch.oid ".length);
      head = FULL_SHA.test(oid) ? oid : null;
    } else if (record.startsWith("1 ")) paths.push(afterFields(record, 8));
    else if (record.startsWith("2 ")) {
      paths.push(afterFields(record, 9));
      i++; // the original path of a rename or copy is its own record
    } else if (record.startsWith("u ")) paths.push(afterFields(record, 10));
    else if (record.startsWith("? ")) paths.push(record.slice(2));
  }
  return { head, paths };
}

/** The path that follows `n` space-separated fields; the path itself may hold spaces. */
function afterFields(record: string, n: number): string {
  let at = 0;
  for (let k = 0; k < n; k++) at = record.indexOf(" ", at) + 1;
  return record.slice(at);
}
