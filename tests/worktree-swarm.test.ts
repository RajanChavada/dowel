import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it, expect, afterEach } from "vitest";
import {
  discoverGitWorktrees,
  joinWorktreeSwarm,
  leaveWorktreeSwarm,
  resolveSwarmContext,
  spawnDiskLightWorktree,
} from "../src/core/worktree-swarm.js";
import { findMissingBarrelExports } from "../src/core/seam.js";
import { FileHotBlackboard } from "../src/core/store.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Dev",
      GIT_AUTHOR_EMAIL: "dev@example.com",
      GIT_COMMITTER_NAME: "Test Dev",
      GIT_COMMITTER_EMAIL: "dev@example.com",
    },
  }).trim();
}

describe("real git worktree auto-coordination & public barrel seam check", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("shares one blackboard and roster automatically across sibling git worktrees without env vars", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-wt-"));
    dirs.push(tmp);
    const mainWt = path.join(tmp, "main-wt");
    const peerWt = path.join(tmp, "peer-wt");
    fs.mkdirSync(mainWt, { recursive: true });

    git(mainWt, ["init", "-b", "main"]);
    fs.writeFileSync(path.join(mainWt, "README.md"), "# demo\n");
    git(mainWt, ["add", "."]);
    git(mainWt, ["commit", "-m", "init"]);
    git(mainWt, ["worktree", "add", "-b", "feat-peer", peerWt]);

    const worktrees = discoverGitWorktrees(peerWt);
    expect(worktrees.length).toBeGreaterThanOrEqual(2);

    const b1 = joinWorktreeSwarm({ repoRoot: mainWt, swarmId: "sprint-42", agent: "data", owns: ["src/types/"] });
    const b2 = joinWorktreeSwarm({ repoRoot: peerWt, swarmId: "sprint-42", agent: "api", owns: ["src/api/", "src/index.ts"] });

    // Both sibling worktrees resolve to the exact same shared blackboard & roster inside git-common-dir!
    expect(b1.blackboardPath).toBe(b2.blackboardPath);
    expect(b1.rosterPath).toBe(b2.rosterPath);

    const roster = JSON.parse(fs.readFileSync(b1.rosterPath, "utf8"));
    expect(Object.keys(roster.agents).sort()).toEqual(["api", "data"]);

    // Agent `data` publishes note, `api` pulls it via resolved context with zero env vars
    const ctx1 = resolveSwarmContext(mainWt);
    const ctx2 = resolveSwarmContext(peerWt);
    expect(ctx1.agent).toBe("data");
    expect(ctx2.agent).toBe("api");

    await new FileHotBlackboard(ctx1.blackboardPath!, ctx1.agent).publish({
      swarmRun: "sprint-42",
      author: "data",
      paths: ["src/types/models.ts"],
      kind: "interface_change",
      fact: "Added RefundConflictError (HTTP 409)",
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    const pulled = await new FileHotBlackboard(ctx2.blackboardPath!, ctx2.agent).pullSince([], 0);
    expect(pulled.notes).toHaveLength(1);
    expect(pulled.notes[0].fact).toContain("RefundConflictError");

    expect(leaveWorktreeSwarm(peerWt)).toBe(true);
    expect(resolveSwarmContext(peerWt).agent).toBeUndefined();
  });

  it("catches newly added peer Error classes omitted from the public barrel src/index.ts", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-barrel-"));
    dirs.push(tmp);
    const baseWs = path.join(tmp, "base");
    const shadow = path.join(tmp, "shadow");
    fs.mkdirSync(path.join(baseWs, "src", "types"), { recursive: true });
    fs.mkdirSync(path.join(shadow, "src", "types"), { recursive: true });

    // Base has only LedgerError
    fs.writeFileSync(path.join(baseWs, "src", "types", "models.ts"), "export class LedgerError extends Error {}\n");
    fs.writeFileSync(path.join(baseWs, "src", "index.ts"), 'export { LedgerError } from "./types/models.js";\n');

    // Shadow has newly added RefundConflictError in peer's models.ts, NOT yet re-exported in api's src/index.ts
    fs.writeFileSync(
      path.join(shadow, "src", "types", "models.ts"),
      "export class LedgerError extends Error {}\nexport class RefundConflictError extends LedgerError {}\n",
    );
    fs.writeFileSync(path.join(shadow, "src", "index.ts"), 'export { LedgerError } from "./types/models.js";\n');

    const roster = {
      agents: {
        data: { owns: ["src/types/"] },
        api: { owns: ["src/index.ts"] },
      },
    };

    const apiErrors = findMissingBarrelExports({
      shadowDir: shadow,
      baseWs,
      barrelFile: "src/index.ts",
      roster,
      agent: "api",
    });
    expect(apiErrors).toHaveLength(1);
    expect(apiErrors[0].code).toBe("CTX_MISSING_EXPORT");
    expect(apiErrors[0].message).toContain("RefundConflictError");

    // Non-owner (`data`) does not get the barrel error
    const dataErrors = findMissingBarrelExports({
      shadowDir: shadow,
      baseWs,
      barrelFile: "src/index.ts",
      roster,
      agent: "data",
    });
    expect(dataErrors).toHaveLength(0);

    // Once api re-exports RefundConflictError -> 0 errors!
    fs.writeFileSync(
      path.join(shadow, "src", "index.ts"),
      'export { LedgerError, RefundConflictError } from "./types/models.js";\n',
    );
    expect(
      findMissingBarrelExports({ shadowDir: shadow, baseWs, barrelFile: "src/index.ts", roster, agent: "api" }),
    ).toHaveLength(0);
  });

  it("spawns a disk-light worktree with symlinked node_modules/.venv and supports worktree-free shared-state joins", () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-light-wt-")));
    dirs.push(tmp);
    const mainWt = path.join(tmp, "repo");
    fs.mkdirSync(path.join(mainWt, "node_modules", "fake-pkg"), { recursive: true });
    fs.mkdirSync(path.join(mainWt, ".venv", "bin"), { recursive: true });
    fs.writeFileSync(path.join(mainWt, "node_modules", "fake-pkg", "index.js"), "module.exports = 1;\n");
    fs.writeFileSync(path.join(mainWt, ".gitignore"), "node_modules/\n.venv/\n");
    fs.writeFileSync(path.join(mainWt, "README.md"), "# app\n");

    git(mainWt, ["init", "-b", "main"]);
    git(mainWt, ["add", "."]);
    git(mainWt, ["commit", "-m", "init"]);

    const spawned = spawnDiskLightWorktree({
      repoRoot: mainWt,
      swarmId: "sprint-light",
      agent: "api",
      owns: ["src/api/"],
    });
    expect(spawned.linkedDeps.sort()).toEqual([".venv", "node_modules"]);
    expect(fs.lstatSync(path.join(spawned.worktreePath, "node_modules")).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(spawned.worktreePath, ".venv")).isSymbolicLink()).toBe(true);
    expect(resolveSwarmContext(spawned.worktreePath).agent).toBe("api");

    // Worktree-free shared-state mode across two completely independent non-git directories
    const dirA = path.join(tmp, "plain-a");
    const dirB = path.join(tmp, "plain-b");
    const shared = path.join(tmp, "shared-swarm-state");
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });

    const bA = joinWorktreeSwarm({ repoRoot: dirA, swarmId: "pane-1", agent: "ui", owns: ["web/"], sharedStateDir: shared });
    const bB = joinWorktreeSwarm({ repoRoot: dirB, swarmId: "pane-1", agent: "api", owns: ["api/"], sharedStateDir: shared });
    expect(bA.blackboardPath).toBe(bB.blackboardPath);
    expect(bA.rosterPath).toBe(bB.rosterPath);
  });
});
