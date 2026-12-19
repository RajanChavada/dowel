import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { formatSeamRepair, seamRepairRound } from "../src/core/seam.js";
import { joinWorktreeSwarm } from "../src/core/worktree-swarm.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const builtCli = path.join(root, "dist", "cli", "index.js");

const dirs: string[] = [];
const tmpDir = (prefix: string): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};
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

const until = async (ready: () => boolean, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

/** Every agent's `.changed.json` in the seam folder, by agent. */
const laneChanges = (seamDir: string): Record<string, { changed: string[]; added: string[] }> =>
  Object.fromEntries(
    fs
      .readdirSync(seamDir)
      .filter((f) => f.endsWith(".changed.json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(seamDir, f), "utf8")))
      .map((c) => [c.agent, c]),
  );

/** A repo with one commit, and a linked worktree per lane joined to one swarm; a lane with no owns joins without `--owns`. */
function swarm(base: Record<string, string>, lanes: Record<string, string[] | undefined>) {
  const dir = tmpDir("ctx-seam-clash-");
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  write(repo, base);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "base");
  const ws: Record<string, string> = {};
  const baseSha: Record<string, string | null | undefined> = {};
  let rosterPath = "";
  for (const [agent, owns] of Object.entries(lanes)) {
    ws[agent] = path.join(dir, agent);
    git(repo, "worktree", "add", "-q", "-b", agent, ws[agent]);
    const binding = joinWorktreeSwarm({ repoRoot: ws[agent], swarmId: "s", agent, ...(owns && { owns }) });
    rosterPath = binding.rosterPath;
    baseSha[agent] = binding.baseSha;
  }
  const ranLog = path.join(dir, "typecheck-ran.log");
  const seamDir = path.join(path.dirname(rosterPath), "seam");
  // the typecheck stand-in records each run, so a clash report can be shown to come before any compile
  const round = (agent: string, command = `echo ${agent} >> ${JSON.stringify(ranLog)}`) =>
    seamRepairRound({ ws: ws[agent], rosterPath, agent, command, waitSeconds: 10, baseSha: baseSha[agent] });
  const ran = (): string[] => (fs.existsSync(ranLog) ? fs.readFileSync(ranLog, "utf8").split("\n").filter(Boolean).sort() : []);
  return { ws, seamDir, ranLog, round, ran };
}

const summary = (res: { errors: Array<{ file: string; line: number; code: string; message: string }> }) =>
  res.errors.map((e) => [e.file, e.line, e.code, e.message]);

describe("pre-compile seam clashes across sibling git worktrees", () => {
  it("CTX_SEAM_COLLISION: both lanes that changed one file hear about it before any typecheck, then re-verify once fixed", async () => {
    const s = swarm({ "src/shared.ts": "export const shared = 1;\n", "src/a.ts": "a\n", "src/b.ts": "b\n" }, { a: undefined, b: undefined });
    write(s.ws.a, { "src/shared.ts": "export const shared = 2;\n", "src/a.ts": "a2\n" });
    git(s.ws.a, "commit", "-q", "-am", "a: committed work still counts as changed");
    write(s.ws.b, { "src/shared.ts": "export const shared = 3;\n", "src/b.ts": "b2\n" });

    const [a, b] = await Promise.all([s.round("a"), s.round("b")]);

    expect(summary(a)).toEqual([["src/shared.ts", 1, "CTX_SEAM_COLLISION", "src/shared.ts is also changed by the b agent."]]);
    expect(summary(b)).toEqual([["src/shared.ts", 1, "CTX_SEAM_COLLISION", "src/shared.ts is also changed by the a agent."]]);
    expect(s.ran()).toEqual([]);
    expect(formatSeamRepair(a.errors)).toContain("Before anything was typechecked");
    expect(formatSeamRepair(a.errors)).not.toContain("merged and typechecked");

    // b gives the file back; the next finish of each lane checks again and the merge is typechecked
    git(s.ws.b, "checkout", "--", "src/shared.ts");
    const bAgain = s.round("b");
    await until(() => !laneChanges(s.seamDir).b.changed.includes("src/shared.ts"));
    expect(await Promise.all([s.round("a"), bAgain])).toEqual([
      { checked: true, errors: [] },
      { checked: true, errors: [] },
    ]);
    expect(s.ran()).toEqual(["a", "b"]);
    expect(await s.round("a")).toEqual({ checked: false, errors: [] });
  });

  it("never carries a lane's ignored env files into the shared seam folder or the merged tree, and still carries committed templates", async () => {
    const MARKER = "DOWEL_TEST_MARKER_never_copy_me";
    const s = swarm(
      {
        ".gitignore": ".env\n.env.*\n!.env.example\n",
        ".env.example": "SECRET=\n",
        "apps/web/.env.example": "TOKEN=\n",
        "apps/web/index.ts": "web\n",
        "src/b.ts": "b\n",
      },
      { a: ["apps/web/"], b: ["src/"] },
    );
    write(s.ws.a, { ".env": `SECRET=${MARKER}\n`, "apps/web/.env.local": `TOKEN=${MARKER}\n`, "apps/web/index.ts": "web2\n" });
    write(s.ws.b, { ".env": `SECRET=${MARKER}\n`, "src/b.ts": "b2\n" });
    const noSecrets = "test ! -e .env && test ! -e apps/web/.env.local && test -e .env.example && test -e apps/web/.env.example";

    const results = await Promise.all(["a", "b"].map((agent) => s.round(agent, `${noSecrets} && echo ${agent} >> ${JSON.stringify(s.ranLog)}`)));

    expect(results).toEqual([
      { checked: true, errors: [] },
      { checked: true, errors: [] },
    ]);
    expect(s.ran()).toEqual(["a", "b"]);
    const published = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? published(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    expect(published(s.seamDir).filter((f) => fs.readFileSync(f, "utf8").includes(MARKER))).toEqual([]);
    expect(fs.readFileSync(path.join(s.seamDir, "a", "apps", "web", ".env.example"), "utf8")).toBe("TOKEN=\n");
  });

  it("CTX_SEAM_OWNERSHIP: a lane without --owns that edits a file a peer owns is told who owns it; the owner waits for the fix", async () => {
    const s = swarm(
      { "src/api/routes.ts": "routes\n", "src/api/other.ts": "other\n", "src/ui/view.ts": "view\n" },
      { api: ["src/api/"], ui: undefined },
    );
    write(s.ws.api, { "src/api/other.ts": "other2\n" });
    write(s.ws.ui, { "src/api/routes.ts": "routes from ui\n", "src/ui/view.ts": "view2\n" });

    const api = s.round("api");
    const ui = await s.round("ui");
    expect(summary(ui)).toEqual([["src/api/routes.ts", 1, "CTX_SEAM_OWNERSHIP", "src/api/routes.ts is owned by the api agent."]]);
    expect(s.ran()).toEqual([]);

    git(s.ws.ui, "checkout", "--", "src/api/routes.ts");
    expect(await s.round("ui")).toEqual({ checked: true, errors: [] });
    expect(await api).toEqual({ checked: true, errors: [] });
    expect(s.ran()).toEqual(["api", "ui"]);
  });

  it("CTX_SEAM_MIGRATION_DUP: two new migrations with one number in one folder, and nothing for other folders or numbers", async () => {
    const s = swarm({ "db/migrations/0041_init.sql": "init\n", "src/a.ts": "a\n" }, { a: undefined, b: undefined });
    write(s.ws.a, {
      "db/migrations/0042_add_users.sql": "users\n",
      "db/migrations/0044_a.sql": "a\n",
      "src/fixtures/0007-a.json": "{}\n",
    });
    git(s.ws.a, "add", ".");
    git(s.ws.a, "commit", "-q", "-m", "a: users migration");
    write(s.ws.b, {
      "db/migrations/0042_add_orders.sql": "orders\n",
      "db/migrations/0043_b.sql": "b\n",
      "other/migrations/0044_b.sql": "b\n",
      "src/fixtures/0007-b.json": "{}\n",
    });

    const [a, b] = await Promise.all([s.round("a"), s.round("b")]);

    expect(summary(a)).toEqual([
      [
        "db/migrations/0042_add_users.sql",
        1,
        "CTX_SEAM_MIGRATION_DUP",
        "db/migrations/0042_add_users.sql takes migration number 0042 in db/migrations/, as does the new 0042_add_orders.sql from the b agent.",
      ],
    ]);
    expect(summary(b)).toEqual([
      [
        "db/migrations/0042_add_orders.sql",
        1,
        "CTX_SEAM_MIGRATION_DUP",
        "db/migrations/0042_add_orders.sql takes migration number 0042 in db/migrations/, as does the new 0042_add_users.sql from the a agent.",
      ],
    ]);
    expect(s.ran()).toEqual([]);
  });

  it("CTX_SEAM_MIGRATION_DUP retry: passes in either retry order once fixed, and stays blocked with compiled notice if left unresolved", async () => {
    // Order 1 (the broken order before B4): agent `a` keeps 0042 and retries BEFORE `b` has written its 0043 changes.
    const unchangedFirst = swarm({ "db/migrations/0041_init.sql": "init\n" }, { a: undefined, b: undefined });
    write(unchangedFirst.ws.a, { "db/migrations/0042_a.sql": "a\n" });
    write(unchangedFirst.ws.b, { "db/migrations/0042_b.sql": "b\n" });
    const [a1, b1] = await Promise.all([unchangedFirst.round("a"), unchangedFirst.round("b")]);
    expect(summary(a1)[0][2]).toBe("CTX_SEAM_MIGRATION_DUP");
    expect(summary(b1)[0][2]).toBe("CTX_SEAM_MIGRATION_DUP");
    expect(unchangedFirst.ran()).toEqual([]);

    fs.renameSync(
      path.join(unchangedFirst.ws.b, "db/migrations/0042_b.sql"),
      path.join(unchangedFirst.ws.b, "db/migrations/0043_b.sql"),
    );
    // Start `a` first and wait until `a` has published while `b.changed.json` is still stale (0042_b.sql).
    const aRetry = unchangedFirst.round("a");
    await until(() => fs.existsSync(path.join(unchangedFirst.seamDir, "a")));
    expect(laneChanges(unchangedFirst.seamDir).b.added).toContain("db/migrations/0042_b.sql");
    const [aRes, bRes] = await Promise.all([aRetry, unchangedFirst.round("b")]);
    expect(aRes).toEqual({ checked: true, errors: [] });
    expect(bRes).toEqual({ checked: true, errors: [] });
    expect(unchangedFirst.ran()).toEqual(["a", "b"]);
    expect(JSON.parse(fs.readFileSync(path.join(unchangedFirst.seamDir, "a.checked"), "utf8")).outcome).toBe("passed");
    expect(JSON.parse(fs.readFileSync(path.join(unchangedFirst.seamDir, "b.checked"), "utf8")).outcome).toBe("passed");

    // Order 2 (reverse): repairing agent `b` retries first, then unchanged `a`.
    const repairedFirst = swarm({ "db/migrations/0041_init.sql": "init\n" }, { a: undefined, b: undefined });
    write(repairedFirst.ws.a, { "db/migrations/0042_a.sql": "a\n" });
    write(repairedFirst.ws.b, { "db/migrations/0042_b.sql": "b\n" });
    await Promise.all([repairedFirst.round("a"), repairedFirst.round("b")]);
    fs.renameSync(
      path.join(repairedFirst.ws.b, "db/migrations/0042_b.sql"),
      path.join(repairedFirst.ws.b, "db/migrations/0043_b.sql"),
    );
    const bRetryFirst = repairedFirst.round("b");
    await until(() => laneChanges(repairedFirst.seamDir).b.added.includes("db/migrations/0043_b.sql"));
    expect(await Promise.all([repairedFirst.round("a"), bRetryFirst])).toEqual([
      { checked: true, errors: [] },
      { checked: true, errors: [] },
    ]);
    expect(repairedFirst.ran()).toEqual(["a", "b"]);

    // Unresolved clash: neither agent fixes 0042 -> both stay blocked after compiling and report that the merge was checked.
    const unresolved = swarm({ "db/migrations/0041_init.sql": "init\n" }, { a: undefined, b: undefined });
    write(unresolved.ws.a, { "db/migrations/0042_a.sql": "a\n" });
    write(unresolved.ws.b, { "db/migrations/0042_b.sql": "b\n" });
    await Promise.all([unresolved.round("a"), unresolved.round("b")]);
    const [aStill, bStill] = await Promise.all([unresolved.round("a"), unresolved.round("b")]);
    expect(summary(aStill)[0][2]).toBe("CTX_SEAM_MIGRATION_DUP");
    expect(summary(bStill)[0][2]).toBe("CTX_SEAM_MIGRATION_DUP");
    expect(unresolved.ran()).toEqual(["a", "b"]);
    expect(formatSeamRepair(aStill.errors, undefined, { compiled: aStill.compiled })).toContain("merged work was typechecked");
    expect(formatSeamRepair(aStill.errors, undefined, { compiled: aStill.compiled })).not.toContain("Before anything was typechecked");
    expect(JSON.parse(fs.readFileSync(path.join(unresolved.seamDir, "a.checked"), "utf8")).outcome).toBe("unproven");
    expect(JSON.parse(fs.readFileSync(path.join(unresolved.seamDir, "b.checked"), "utf8")).outcome).toBe("unproven");
  });

  it("CTX_SEAM_COLLISION retry: passes when the unchanged agent retries before the peer restores the shared file", async () => {
    const s = swarm({ "src/shared.ts": "export const shared = 1;\n", "src/a.ts": "a\n", "src/b.ts": "b\n" }, { a: undefined, b: undefined });
    write(s.ws.a, { "src/shared.ts": "export const shared = 2;\n", "src/a.ts": "a2\n" });
    write(s.ws.b, { "src/shared.ts": "export const shared = 3;\n", "src/b.ts": "b2\n" });
    await Promise.all([s.round("a"), s.round("b")]);
    expect(s.ran()).toEqual([]);

    git(s.ws.b, "checkout", "--", "src/shared.ts");
    const aRetry = s.round("a");
    await until(() => fs.existsSync(path.join(s.seamDir, "a")));
    expect(laneChanges(s.seamDir).b.changed).toContain("src/shared.ts");
    expect(await Promise.all([aRetry, s.round("b")])).toEqual([
      { checked: true, errors: [] },
      { checked: true, errors: [] },
    ]);
    expect(s.ran()).toEqual(["a", "b"]);
  });

  it("no overlap: 0 errors, and each shadow merge holds the other zero-config lane's changed files", async () => {
    const s = swarm(
      { "src/api/routes.ts": "export const route = 1;\n", "src/ui/view.ts": "export const view = 1;\n", "db/migrations/0041_init.sql": "init\n" },
      { a: undefined, b: undefined },
    );
    write(s.ws.a, { "src/api/routes.ts": "export const route = 2; // by a\n", "db/migrations/0042_a.sql": "a\n" });
    write(s.ws.b, { "src/ui/view.ts": "export const view = 2; // by b\n", "db/migrations/0043_b.sql": "b\n" });
    const merged = `cat src/api/routes.ts src/ui/view.ts >> ${JSON.stringify(s.ranLog)}`;

    expect(await Promise.all([s.round("a", merged), s.round("b", merged)])).toEqual([
      { checked: true, errors: [] },
      { checked: true, errors: [] },
    ]);
    expect(s.ran()).toEqual([
      "export const route = 2; // by a",
      "export const route = 2; // by a",
      "export const view = 2; // by b",
      "export const view = 2; // by b",
    ]);
    expect(laneChanges(s.seamDir)).toMatchObject({
      a: { changed: ["db/migrations/0042_a.sql", "src/api/routes.ts"], added: ["db/migrations/0042_a.sql"] },
      b: { changed: ["db/migrations/0043_b.sql", "src/ui/view.ts"], added: ["db/migrations/0043_b.sql"] },
    });
  });

  it("answers a 2-lane, 200-changed-file clash in a median under 100 ms over 5 runs, before any typecheck", async () => {
    const base = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`src/f${String(i).padStart(3, "0")}.ts`, `export const v${i} = 0;\n`]));
    const s = swarm({ ...base, "db/migrations/0001_init.sql": "init\n" }, { a: undefined, b: undefined });
    for (const agent of ["a", "b"]) {
      write(s.ws[agent], Object.fromEntries(Object.keys(base).map((f, i) => [f, `export const v${i} = "${agent}";\n`])));
      write(s.ws[agent], Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`src/${agent}/n${i}.ts`, `${agent}\n`])));
      write(s.ws[agent], Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`db/migrations/00${10 + i}_${agent}.sql`, `${agent}\n`])));
    }
    const first = await Promise.all([s.round("a"), s.round("b")]);
    expect(first.map((r) => r.errors.length)).toEqual([110, 110]);
    expect(laneChanges(s.seamDir).b.changed).toHaveLength(200);

    const times: number[] = [];
    for (let run = 0; run < 5; run++) {
      for (const marker of fs.readdirSync(s.seamDir).filter((f) => f === "a.checked" || /^a-[0-9a-f]+\.clashed$/.test(f))) {
        fs.rmSync(path.join(s.seamDir, marker));
      }
      const start = performance.now();
      const res = await s.round("a");
      times.push(performance.now() - start);
      expect(res.errors.filter((e) => e.code === "CTX_SEAM_COLLISION")).toHaveLength(100);
      expect(res.errors.filter((e) => e.code === "CTX_SEAM_MIGRATION_DUP")).toHaveLength(10);
    }
    expect(s.ran()).toEqual([]);
    times.sort((x, y) => x - y);
    expect(times[2], `pre-compile times (ms): ${times.map((t) => t.toFixed(1)).join(", ")}`).toBeLessThan(process.env.CI ? 250 : 100);
  });
});

describe("zero-config swarm through the built CLI", () => {
  beforeAll(() => {
    if (!fs.existsSync(builtCli)) throw new Error(`${builtCli} is missing: run \`npm run build\` before \`npm test\``);
  });

  const env = (home: string): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = { ...process.env, CTX_HOME: home, NODE_PATH: "" };
    for (const key of ["CLAUDE_PROJECT_DIR", "CTX_BLACKBOARD", "CTX_SWARM_ROSTER", "CTX_AGENT", "CTX_HOOK_LOG"]) delete e[key];
    return e;
  };
  const cli = (cwd: string, home: string, ...args: string[]): string =>
    execFileSync(process.execPath, [builtCli, ...args], { cwd, env: env(home), encoding: "utf8" });
  const stop = (ws: string, home: string, payload: object) =>
    new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [builtCli, "hook", "stop"], { cwd: ws, env: env(home), stdio: ["pipe", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (c: string) => (stderr += c));
      child.once("error", reject);
      child.once("close", (status) => resolve({ status, stderr }));
      child.stdin.end(JSON.stringify({ session_id: `s-${path.basename(ws)}`, cwd: ws, ...payload }));
    });

  it("joins and spawns without --owns, and reports the shared file and the duplicate migration before tsc runs", async () => {
    const dir = tmpDir("ctx-seam-cli-");
    const home = path.join(dir, "home");
    const repo = path.join(dir, "repo");
    const tscRan = path.join(dir, "tsc-ran.log");
    const tsc = [process.execPath, path.join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "--pretty", "false", "src/shared.ts"];
    const command = `${JSON.stringify(process.execPath)} -e "require('fs').appendFileSync(process.argv[1], 'tsc\\n')" ${JSON.stringify(tscRan)} && ${tsc.map((a) => JSON.stringify(a)).join(" ")}`;
    fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    write(repo, {
      "src/shared.ts": "export const shared: number = 1;\n",
      "migrations/0041_init.sql": "init\n",
      ".context/config.yaml": `swarm:\n  seam_check_command: ${JSON.stringify(command)}\n  seam_wait_seconds: 20\n`,
    });
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "base");
    const baseSha = git(repo, "rev-parse", "HEAD").trim();

    const a = path.join(dir, "a");
    const b = path.join(dir, "b");
    cli(repo, home, "swarm", "spawn", "a", "--name", "s", "--repo", repo, "--dir", a);
    git(repo, "worktree", "add", "-q", "-b", "b", b);
    expect(cli(b, home, "swarm", "join", "--name", "s", "--agent", "b", "--repo", b)).toContain("Owns       : the files this checkout changes");
    for (const ws of [a, b]) {
      expect(JSON.parse(fs.readFileSync(path.join(ws, ".context", "swarm.active.json"), "utf8"))).toMatchObject({ owns: [], baseSha });
    }

    write(a, { "src/shared.ts": "export const shared: number = 2;\n", "migrations/0042_a.sql": "a\n" });
    git(a, "add", ".");
    git(a, "commit", "-q", "-m", "a");
    write(b, { "src/shared.ts": "export const shared: number = 3;\n", "migrations/0042_b.sql": "b\n" });

    const [stopA, stopB] = await Promise.all([stop(a, home, {}), stop(b, home, {})]);

    expect(stopA.status).toBe(2);
    expect(stopA.stderr).toContain("src/shared.ts(1): error CTX_SEAM_COLLISION: src/shared.ts is also changed by the b agent.");
    expect(stopA.stderr).toContain(
      "migrations/0042_a.sql(1): error CTX_SEAM_MIGRATION_DUP: migrations/0042_a.sql takes migration number 0042 in migrations/, as does the new 0042_b.sql from the b agent.",
    );
    expect(stopB.status).toBe(2);
    expect(stopB.stderr).toContain("src/shared.ts(1): error CTX_SEAM_COLLISION: src/shared.ts is also changed by the a agent.");
    expect(stopB.stderr).toContain("migrations/0042_b.sql(1): error CTX_SEAM_MIGRATION_DUP");
    expect(fs.existsSync(tscRan)).toBe(false);
    const seamDir = path.join(repo, ".git", "ctx-swarm", "s", "seam");
    expect(laneChanges(seamDir)).toMatchObject({
      a: { changed: ["migrations/0042_a.sql", "src/shared.ts"], added: ["migrations/0042_a.sql"] },
      b: { changed: ["migrations/0042_b.sql", "src/shared.ts"], added: ["migrations/0042_b.sql"] },
    });

    // b gives the shared file back and renumbers its migration; both finishes now reach tsc on the merged work
    git(b, "checkout", "--", "src/shared.ts");
    fs.renameSync(path.join(b, "migrations", "0042_b.sql"), path.join(b, "migrations", "0043_b.sql"));
    const stopBAgain = stop(b, home, { stop_hook_active: true });
    await until(() => laneChanges(seamDir).b.added.includes("migrations/0043_b.sql"), 15_000);
    const [stopAAgain, stopBDone] = await Promise.all([stop(a, home, { stop_hook_active: true }), stopBAgain]);

    expect(stopAAgain).toEqual({ status: 0, stderr: "" });
    expect(stopBDone).toEqual({ status: 0, stderr: "" });
    expect(fs.readFileSync(tscRan, "utf8")).toBe("tsc\ntsc\n");
  }, 60_000);
});
