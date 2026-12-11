import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { findMissingIgnoredEnvFiles, formatMissingEnvNotice, spawnDiskLightWorktree } from "../src/core/worktree-swarm.js";

const MARKER = "DOWEL_TEST_MARKER_never_print_me";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.excludesFile=/dev/null", ...args], { cwd, encoding: "utf8" });

const write = (dir: string, files: Record<string, string>): void => {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
};

/** A main checkout with `tracked` committed, then `untracked` written on top. */
function mainCheckout(tracked: Record<string, string>, untracked: Record<string, string> = {}): string {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-env-notice-")));
  dirs.push(tmp);
  const main = path.join(tmp, "repo");
  fs.mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  write(main, tracked);
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "base");
  write(main, untracked);
  return main;
}

const tracked = {
  ".gitignore": ".env*\n!.env.example\nnode_modules/\ndist/\n",
  ".env.example": "PORT=<placeholder>\n",
  "apps/web/index.ts": "export const web = 1;\n",
};
const ignoredEnv = {
  ".env": `SECRET=${MARKER}\n`,
  "apps/web/.env.local": `LOCAL=${MARKER}\n`,
  "node_modules/pkg/.env": `PKG=${MARKER}\n`,
  "dist/.env": `DIST=${MARKER}\n`,
};

describe("ignored env files a lane lacks: names only", () => {
  it("names the main checkout's ignored env files a spawned lane lacks, and the lane still has neither", () => {
    const main = mainCheckout(tracked, ignoredEnv);
    const spawned = spawnDiskLightWorktree({ repoRoot: main, swarmId: "s", agent: "api" });

    expect(spawned.missingEnvFiles).toEqual([".env", "apps/web/.env.local"]);
    expect(fs.readdirSync(spawned.worktreePath)).not.toContain(".env");
    expect(fs.readdirSync(spawned.worktreePath)).toContain(".env.example");
    expect(fs.readdirSync(path.join(spawned.worktreePath, "apps", "web"))).toEqual(["index.ts"]);

    const notice = formatMissingEnvNotice(spawned.missingEnvFiles);
    expect(notice).toContain(".env, apps/web/.env.local");
    expect(notice).toMatch(/dowel never copies or links them\.$/);
    expect(notice).not.toContain(MARKER);
    expect(notice).not.toContain("SECRET");
  });

  it("leaves out files under wholly ignored folders and files the lane already has, even with no linked deps", () => {
    const main = mainCheckout(tracked, ignoredEnv);
    const lane = path.join(path.dirname(main), "lane");
    git(main, "worktree", "add", "-q", "-b", "lane", lane);
    write(lane, { ".env": "SECRET=lane-own\n" });

    expect(findMissingIgnoredEnvFiles(lane)).toEqual(["apps/web/.env.local"]);
  });

  it("returns nothing when the main checkout has no ignored env files", () => {
    const main = mainCheckout(tracked);
    const spawned = spawnDiskLightWorktree({ repoRoot: main, swarmId: "s", agent: "api" });

    expect(spawned.missingEnvFiles).toEqual([]);
    expect(formatMissingEnvNotice([])).toBeNull();
  });

  it("returns nothing for the main checkout itself and outside git", () => {
    const main = mainCheckout(tracked, ignoredEnv);
    expect(findMissingIgnoredEnvFiles(main)).toEqual([]);

    const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-env-plain-")));
    dirs.push(plain);
    write(plain, { ".env": `SECRET=${MARKER}\n` });
    expect(findMissingIgnoredEnvFiles(plain)).toEqual([]);
  });
});
