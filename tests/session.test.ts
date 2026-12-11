import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { changedFiles, resolveHeadSha } from "../src/core/git.js";
import { ensureSessionBaseline, guardDrift, SessionBaseline } from "../src/core/session.js";

const repo = fileURLToPath(new URL("..", import.meta.url));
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
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.excludesFile=/dev/null", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  );

const write = (root: string, rel: string, content: string): void => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
};

const sha256 = (content: string): string => createHash("sha256").update(content).digest("hex");

const commitAll = (root: string, message: string): void => {
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", message);
};

const newRepo = (prefix: string): string => {
  const root = tmpDir(prefix);
  git(root, "init", "-q", "-b", "main");
  return root;
};

const SETTINGS = {
  permissions: { allow: ["Bash(npm test)"] },
  hooks: { PreToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "dowel hook pre-tool" }] }] },
};

/** A repo whose rules sit in every guarded place, committed once. */
const ruledRepo = (): string => {
  const root = newRepo("ctx-session-ruled-");
  write(root, ".context/checks/no-console.check.yaml", "id: no-console\n");
  write(root, ".context/checks/team/no-any.check.yaml", "id: no-any\n");
  write(root, ".context/config.yaml", "version: 1\n");
  write(root, ".claude/settings.json", JSON.stringify(SETTINGS, null, 2));
  write(root, ".codex/hooks.json", '{"hooks":{}}\n');
  write(root, "src/app.ts", "export const a = 1;\n");
  commitAll(root, "init");
  return root;
};

const sessionFiles = (home: string): string[] => fs.readdirSync(path.join(home, "sessions")).sort();

describe("ensureSessionBaseline", () => {
  it("records HEAD and a hash of every guarded rule, and later calls get that first baseline though HEAD and rules moved", () => {
    const root = ruledRepo();
    const home = tmpDir("ctx-session-home-");
    const head = git(root, "rev-parse", "HEAD").trim();

    const first = ensureSessionBaseline(root, home, "s1");

    expect(first).toMatchObject({ v: 1, sessionId: "s1", baseSha: head });
    expect(Object.keys(first.guarded)).toEqual([
      ".claude/settings.json",
      ".codex/hooks.json",
      ".context/checks/no-console.check.yaml",
      ".context/checks/team/no-any.check.yaml",
      ".context/config.yaml",
    ]);
    expect(first.guarded[".context/checks/no-console.check.yaml"]).toBe(sha256("id: no-console\n"));
    expect(first.guarded[".codex/hooks.json"]).toBe(sha256('{"hooks":{}}\n'));

    write(root, ".context/checks/no-console.check.yaml", "id: weakened\n");
    write(root, "src/app.ts", "export const a = 2;\n");
    commitAll(root, "move HEAD");

    expect(ensureSessionBaseline(root, home, "s1")).toEqual(first);
    expect(sessionFiles(home)).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(home, "sessions", sessionFiles(home)[0]), "utf8"))).toEqual(first);
    expect(ensureSessionBaseline(root, home, "s2").baseSha).toBe(git(root, "rev-parse", "HEAD").trim());
  });

  it("has a null baseSha outside git and on an unborn HEAD, and still guards the rules", () => {
    const plain = tmpDir("ctx-session-plain-");
    write(plain, ".context/checks/a.check.yaml", "id: a\n");
    const unborn = newRepo("ctx-session-unborn-");
    write(unborn, ".context/config.yaml", "version: 1\n");
    const home = tmpDir("ctx-session-home-");

    expect(ensureSessionBaseline(plain, home, "plain")).toMatchObject({ baseSha: null, guarded: { ".context/checks/a.check.yaml": sha256("id: a\n") } });
    expect(ensureSessionBaseline(unborn, home, "unborn")).toMatchObject({ baseSha: null, guarded: { ".context/config.yaml": sha256("version: 1\n") } });
    expect(resolveHeadSha(plain)).toBeNull();
    expect(resolveHeadSha(unborn)).toBeNull();
  });

  it("replaces a corrupt, empty or other-version baseline file, then keeps the replacement", () => {
    const root = ruledRepo();
    const home = tmpDir("ctx-session-home-");
    const first = ensureSessionBaseline(root, home, "s");
    const file = path.join(home, "sessions", sessionFiles(home)[0]);
    commitAll(root, "move HEAD");
    const head = git(root, "rev-parse", "HEAD").trim();

    for (const broken of ["{not json", "", JSON.stringify({ ...first, v: 2 }), JSON.stringify({ ...first, sessionId: "other" }), "null"]) {
      fs.writeFileSync(file, broken);

      const recovered = ensureSessionBaseline(root, home, "s");

      expect(recovered).toMatchObject({ v: 1, sessionId: "s", baseSha: head });
      expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(recovered);
      expect(ensureSessionBaseline(root, home, "s")).toEqual(recovered);
      expect(sessionFiles(home)).toEqual([path.basename(file)]);
    }
  });

  // Fills the file 40 ms after it turns empty, like a first caller between its open("wx") and its write.
  const FILLER = `
const fs = require("fs");
const [file, data] = process.argv.slice(1);
process.stdout.write("ready");
const poll = setInterval(() => {
  if (fs.statSync(file).size > 0) return;
  clearInterval(poll);
  setTimeout(() => fs.writeFileSync(file, data), 40);
}, 2);
`;

  it("waits for a first caller that created the file and has not filled it yet, rather than replacing its baseline", async () => {
    const root = ruledRepo();
    const home = tmpDir("ctx-session-home-");
    const theirs = { ...ensureSessionBaseline(root, home, "s"), startedAt: "2000-01-01T00:00:00.000Z" };
    const file = path.join(home, "sessions", sessionFiles(home)[0]);
    const filler = spawn(process.execPath, ["-e", FILLER, file, JSON.stringify(theirs)], { stdio: ["ignore", "pipe", "inherit"] });
    const exited = new Promise((resolve) => filler.once("exit", resolve));
    await new Promise((resolve) => filler.stdout.once("data", resolve));
    fs.writeFileSync(file, "");

    expect(ensureSessionBaseline(root, home, "s")).toEqual(theirs);
    expect(await exited).toBe(0);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(theirs);
  });

  it("keeps every session file inside home/sessions, one per distinct id", () => {
    const root = tmpDir("ctx-session-ids-");
    const home = path.join(tmpDir("ctx-session-home-"), "home");
    const ids = ["../../escape", "..", "a/b", "a_b", "A", "a", "", "x".repeat(300)];

    for (const id of ids) expect(ensureSessionBaseline(root, home, id).sessionId).toBe(id);

    expect(fs.readdirSync(path.dirname(home))).toEqual(["home"]);
    expect(fs.readdirSync(home)).toEqual(["sessions"]);
    expect(sessionFiles(home)).toHaveLength(ids.length);
    for (const id of ids) expect(ensureSessionBaseline(root, home, id).sessionId).toBe(id);
    expect(sessionFiles(home)).toHaveLength(ids.length);
  });

  // Loads dowel, reports ready, then starts one session per trial at a shared instant, so every process races the create.
  const STARTER = `
const [mod, root, home, trials, gapMs] = process.argv.slice(2);
const { ensureSessionBaseline } = await import(mod);
process.stdout.write("ready\\n");
const startAt = await new Promise((resolve) => process.stdin.once("data", (d) => resolve(Number(String(d).trim()))));
for (let t = 0; t < Number(trials); t++) {
  const at = startAt + t * Number(gapMs);
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, at - Date.now() - 3)));
  while (Date.now() < at);
  process.stdout.write(JSON.stringify(ensureSessionBaseline(root, home, "race-" + t)) + "\\n");
}
`;

  it("gives 8 processes that start the same session at once the same baseline, in 10 of 10 trials", async () => {
    const root = ruledRepo();
    const home = tmpDir("ctx-session-home-");
    const script = path.join(tmpDir("ctx-session-script-"), "starter.mjs");
    fs.writeFileSync(script, STARTER);
    const mod = pathToFileURL(path.join(repo, "src", "core", "session.ts")).href;
    const procs = 8;
    const trials = 10;

    const children = Array.from({ length: procs }, () =>
      spawn(process.execPath, ["--import", "tsx", script, mod, root, home, String(trials), "40"], { cwd: repo, stdio: ["pipe", "pipe", "inherit"] }),
    );
    const outputs = children.map((c) => {
      let out = "";
      c.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
      return new Promise<{ code: number | null; out: string }>((resolve) => c.once("exit", (code) => resolve({ code, out })));
    });
    await Promise.all(children.map((c) => new Promise<void>((resolve) => c.stdout.once("data", () => resolve()))));
    const startAt = Date.now() + 200;
    for (const c of children) c.stdin.end(`${startAt}\n`);
    const results = await Promise.all(outputs);

    expect(results.map((r) => r.code)).toEqual(Array(procs).fill(0));
    const perProc = results.map((r) => r.out.trim().split("\n").slice(1).map((line) => JSON.parse(line) as SessionBaseline));
    for (let t = 0; t < trials; t++) {
      const stored = JSON.parse(fs.readFileSync(path.join(home, "sessions", sessionFiles(home).find((f) => f.startsWith(`race-${t}-`))!), "utf8"));
      expect(stored.sessionId).toBe(`race-${t}`);
      expect(perProc.map((runs) => runs[t])).toEqual(Array(procs).fill(stored));
    }
    expect(sessionFiles(home)).toHaveLength(trials);
  });
});

describe("changedFiles", () => {
  it("lists staged, unstaged and untracked edits, then commits made since base, without deletions, ignored or untouched files", () => {
    const root = newRepo("ctx-changed-");
    for (const f of ["keep.txt", "staged.txt", "unstaged.txt", "rm-unstaged.txt", "rm-staged.txt", "rm-committed.txt"]) write(root, f, `${f}\n`);
    write(root, ".gitignore", "*.log\n");
    commitAll(root, "init");
    const base = resolveHeadSha(root)!;

    write(root, "staged.txt", "staged edit\n");
    write(root, "new staged.txt", "n\n");
    git(root, "add", "staged.txt", "new staged.txt");
    git(root, "rm", "-q", "rm-staged.txt");
    write(root, "unstaged.txt", "unstaged edit\n");
    fs.rmSync(path.join(root, "rm-unstaged.txt"));
    const odd = ["dir with space/[id]/page (1).tsx", "ünïcødé.md", 'quote"tab\there.txt', "line\nbreak.txt", "1 2 3.txt"];
    for (const f of odd) write(root, f, "x\n");
    write(root, "debug.log", "ignored\n");
    const uncommitted = ["new staged.txt", "staged.txt", "unstaged.txt", ...odd];

    expect(changedFiles(root, base)).toEqual([...uncommitted].sort());

    git(root, "add", "staged.txt", "new staged.txt", "dir with space");
    git(root, "commit", "-q", "-m", "after base");
    write(root, "committed.txt", "c\n");
    git(root, "rm", "-q", "rm-committed.txt");
    commitAll(root, "after base, again");
    write(root, "committed.txt", "c, edited again\n");

    expect(changedFiles(root, base)).toEqual([...uncommitted, "committed.txt"].sort());
  });

  it("is empty when nothing changed since base", () => {
    const root = newRepo("ctx-changed-none-");
    write(root, "a.txt", "a\n");
    commitAll(root, "init");

    expect(changedFiles(root, resolveHeadSha(root))).toEqual([]);
  });

  it("on an unborn HEAD lists the staged and untracked files that exist, and keeps them after a first commit", () => {
    const root = newRepo("ctx-changed-unborn-");
    write(root, ".gitignore", "*.log\n");
    write(root, "staged.ts", "s\n");
    write(root, "staged-then-deleted.ts", "d\n");
    git(root, "add", "staged.ts", "staged-then-deleted.ts");
    fs.rmSync(path.join(root, "staged-then-deleted.ts"));
    write(root, "src/untracked file.ts", "u\n");
    write(root, "debug.log", "ignored\n");

    expect(changedFiles(root, null)).toEqual([".gitignore", "src/untracked file.ts", "staged.ts"]);
    commitAll(root, "first");
    expect(changedFiles(root, null)).toEqual([".gitignore", "src/untracked file.ts", "staged.ts"]);
  });

  it("is null outside git, and for a baseSha git cannot use", () => {
    const plain = tmpDir("ctx-changed-plain-");
    write(plain, "a.txt", "a\n");
    const root = newRepo("ctx-changed-badsha-");
    commitAll(root, "init");
    const outFile = path.join(plain, "injected");

    expect(changedFiles(plain, null)).toBeNull();
    expect(changedFiles(plain, "a".repeat(40))).toBeNull();
    expect(changedFiles(root, "0".repeat(40))).toBeNull();
    expect(changedFiles(root, `--output=${outFile}`)).toBeNull();
    expect(changedFiles(root, "HEAD")).toBeNull();
    expect(fs.existsSync(outFile)).toBe(false);
  });

  it("is relative to, and limited to, a folder that sits below the git root", () => {
    const root = newRepo("ctx-changed-sub-");
    write(root, "packages/app/keep.ts", "k\n");
    commitAll(root, "init");
    const base = resolveHeadSha(root);
    write(root, "packages/app/src/edit.ts", "e\n");
    write(root, "packages/app/keep.ts", "k2\n");
    write(root, "outside.ts", "o\n");

    expect(changedFiles(path.join(root, "packages", "app"), base)).toEqual(["keep.ts", "src/edit.ts"]);
    expect(changedFiles(root, base)).toEqual(["outside.ts", "packages/app/keep.ts", "packages/app/src/edit.ts"]);
    commitAll(root, "after base");
    expect(changedFiles(path.join(root, "packages", "app"), base)).toEqual(["keep.ts", "src/edit.ts"]);
  });

  it("answers on the dowel repo itself in a median under 30 ms over 21 runs", () => {
    const base = resolveHeadSha(repo);
    expect(changedFiles(repo, base)).not.toBeNull();
    const times = Array.from({ length: 21 }, () => {
      const start = performance.now();
      changedFiles(repo, base);
      return performance.now() - start;
    }).sort((a, b) => a - b);

    expect(times[10]).toBeLessThan(30);
  });
});

describe("guardDrift", () => {
  const settingsPath = (root: string): string => path.join(root, ".claude", "settings.json");

  it("ignores edits to .claude/settings.json outside hooks, and reports hooks edited, emptied of hooks, corrupted or deleted", () => {
    const root = ruledRepo();
    const baseline = ensureSessionBaseline(root, tmpDir("ctx-drift-home-"), "s");
    const settingsDrift = (settings: string): ReturnType<typeof guardDrift> => {
      fs.writeFileSync(settingsPath(root), settings);
      return guardDrift(root, baseline);
    };

    expect(guardDrift(root, baseline)).toEqual([]);
    expect(settingsDrift(JSON.stringify({ hooks: SETTINGS.hooks, permissions: { allow: ["Bash(*)"] }, model: "x" }))).toEqual([]);
    expect(settingsDrift(JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: "dowel hook pre-tool", type: "command" }], matcher: "Edit|Write" }] } }))).toEqual([]);
    expect(settingsDrift(JSON.stringify({ ...SETTINGS, hooks: { PreToolUse: [] } }))).toEqual([{ path: ".claude/settings.json", change: "modified" }]);
    expect(settingsDrift(JSON.stringify({ permissions: SETTINGS.permissions }))).toEqual([{ path: ".claude/settings.json", change: "removed" }]);
    expect(settingsDrift("{ not json")).toEqual([{ path: ".claude/settings.json", change: "modified" }]);
    fs.rmSync(settingsPath(root));
    expect(guardDrift(root, baseline)).toEqual([{ path: ".claude/settings.json", change: "removed" }]);
  });

  it("reports removed and edited rule files in path order, and a rule added mid-session is not drift", () => {
    const root = ruledRepo();
    const baseline = ensureSessionBaseline(root, tmpDir("ctx-drift-home-"), "s");

    write(root, ".context/checks/extra.check.yaml", "id: extra\n");
    write(root, ".context/checks/new/deeper.check.yaml", "id: deeper\n");
    expect(guardDrift(root, baseline)).toEqual([]);

    fs.rmSync(path.join(root, ".context/checks/no-console.check.yaml"));
    write(root, ".context/checks/team/no-any.check.yaml", "id: no-any\nseverity: off\n");
    write(root, ".context/config.yaml", "version: 1\nguard: {}\n");
    fs.rmSync(path.join(root, ".codex/hooks.json"));

    expect(guardDrift(root, baseline)).toEqual([
      { path: ".codex/hooks.json", change: "removed" },
      { path: ".context/checks/no-console.check.yaml", change: "removed" },
      { path: ".context/checks/team/no-any.check.yaml", change: "modified" },
      { path: ".context/config.yaml", change: "modified" },
    ]);
  });

  it("does not guard a settings.json that had no hooks or was not JSON at the start, so adding hooks later is not drift", () => {
    for (const start of [JSON.stringify({ permissions: SETTINGS.permissions }), "{ not json"]) {
      const root = tmpDir("ctx-drift-nohooks-");
      write(root, ".claude/settings.json", start);
      const baseline = ensureSessionBaseline(root, tmpDir("ctx-drift-home-"), "s");

      expect(baseline.guarded).toEqual({});
      fs.writeFileSync(settingsPath(root), JSON.stringify(SETTINGS));
      expect(guardDrift(root, baseline)).toEqual([]);
    }
  });
});
