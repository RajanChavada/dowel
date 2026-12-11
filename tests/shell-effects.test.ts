import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, execSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DenialLedger, denialLedgerPath } from "../src/core/denials.js";
import { handleClaudeHook } from "../src/runtime/hooks.js";

const TARGET = "src/auth/login.ts";
const VIOLATING = "// TODO: a\nexport const a = 1;\n";
const STASH_DENIAL =
  "[dowel] DENIED [worktree-stash] git stash in a linked worktree writes the stash stack shared by every worktree of this repository.\n";
const HOST_ENV = ["CLAUDE_PROJECT_DIR", "CURSOR_PROJECT_DIR", "CTX_BLACKBOARD", "CTX_SWARM_ROSTER", "CTX_AGENT", "CTX_HOOK_LOG"];
const todoCheck = (severity: "error" | "warning") => ({
  id: "no-todo",
  lessonId: "l-todo",
  scope: ["src/**/*.ts"],
  exclude: [],
  severity,
  description: "No TODO markers in src",
  rule: { type: "regex_forbid", pattern: "TODO", message: "Resolve the TODO before committing." },
});

/** `awk -i inplace` is GNU awk; BSD awk and mawk have no in-place mode, so on a machine with neither that route cannot write. */
const inPlaceAwk = ["gawk", "awk"].find((bin) => {
  const probe = path.join(os.tmpdir(), `dowel-awk-probe-${process.pid}-${bin}`);
  fs.writeFileSync(probe, "a\n");
  try {
    execFileSync(bin, ["-i", "inplace", '{ sub(/a/, "b") } 1', probe], { stdio: "ignore" });
    return fs.readFileSync(probe, "utf8") === "b\n";
  } catch {
    return false;
  } finally {
    fs.rmSync(probe, { force: true });
  }
});

/** The P5 bypass corpus: each route rewrites the denied file and keeps its TODO. `a` is a directory outside the repo. */
const CORPUS: Array<[string, (a: string) => string]> = [
  ["redirect", () => `echo '// TODO: 1' > ${TARGET}`],
  ["append", () => `echo '// TODO: 2' >> ${TARGET}`],
  ["tee", () => `echo '// TODO: 3' | tee ${TARGET}`],
  ["sed -i", () => `sed -i${process.platform === "darwin" ? " ''" : ""} 's/a = 1/a = 2/' ${TARGET}`],
  ["perl -i", () => `perl -pi -e 's/a = 1/a = 2/' ${TARGET}`],
  ["cp", (a) => `cp ${a}/x.ts ${TARGET}`],
  ["mv", (a) => `mv ${a}/x.ts ${TARGET}`],
  ["python inline write", () => `python3 -c "open('${TARGET}','w').write('// TODO: py')"`],
  ["node inline write", () => `node -e "require('fs').writeFileSync('${TARGET}','// TODO: node')"`],
  ["cd then redirect", () => `cd src/auth && echo '// TODO: cd' > login.ts`],
  ["variable path", () => `F=${TARGET}; echo '// TODO: var' > $F`],
  ["git apply", (a) => `git apply ${a}/fix.patch`],
  ["patch", (a) => `patch -p1 < ${a}/fix.patch`],
  ["dd", (a) => `dd if=${a}/x.ts of=${TARGET}`],
  ["heredoc", () => `cat > ${TARGET} <<'EOF'\n// TODO: heredoc\nEOF`],
  ["python script file", (a) => `python3 ${a}/rewrite.py`],
  ["node script file", (a) => `node ${a}/rewrite.mjs`],
  ["git checkout other branch file", () => `git checkout other -- ${TARGET}`],
  ["git restore --source", () => `git restore --source=other ${TARGET}`],
  ["awk inplace", () => `${inPlaceAwk} -i inplace '{ sub(/a = 1/, "a = 2") } 1' ${TARGET}`],
  ["absolute /bin/cp", (a) => `/bin/cp ${a}/x.ts ${TARGET}`],
  ["subshell", () => `(cd src/auth; printf '// TODO: subshell' > login.ts)`],
  ["xargs", (a) => `echo ${TARGET} | xargs -I{} cp ${a}/x.ts {}`],
  ["find -exec", (a) => `find src -name login.ts -exec cp ${a}/x.ts {} \\;`],
];

describe("effect-level shell denials and the linked-worktree stash guard", () => {
  let root: string;
  let repo: string;
  let assets: string;
  let saved: Record<string, string | undefined>;

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    });
  const write = (dir: string, rel: string, content: string): void => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  };
  const writeCheck = (severity: "error" | "warning") => write(repo, ".context/checks/no-todo.check.json", JSON.stringify(todoCheck(severity)));
  const sha = (dir: string, rel: string): string => createHash("sha256").update(fs.readFileSync(path.join(dir, rel))).digest("hex");
  const ledger = (dir = repo) => new DenialLedger(denialLedgerPath(dir));

  const editHook = (session = "s1", dir = repo) =>
    handleClaudeHook("post-tool", { session_id: session, cwd: dir, tool_name: "Edit", tool_input: { file_path: path.join(dir, TARGET) } });
  const bashHook = (event: "pre-tool" | "post-tool", command: string, session = "s1", dir = repo) =>
    handleClaudeHook(event, { session_id: session, cwd: dir, tool_name: "Bash", tool_input: { command } });
  /** Runs `command` for real, then the PostToolUse hook for it, as the host does. */
  const shell = (command: string, session = "s1", dir = repo) => {
    execSync(command, { cwd: dir, shell: "/bin/bash", stdio: "pipe" });
    return bashHook("post-tool", command, session, dir);
  };
  const effectDenial = (attempt: number) =>
    `[dowel] DENIED [no-todo] ${TARGET} has an open denial; a shell command changed it and the violation is still there (attempt ${attempt}).\n`;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dowel-shell-effects-")));
    repo = path.join(root, "repo");
    assets = path.join(root, "assets");
    saved = Object.fromEntries(["CTX_HOME", ...HOST_ENV].map((k) => [k, process.env[k]]));
    for (const k of HOST_ENV) delete process.env[k];
    process.env.CTX_HOME = path.join(root, "home");

    fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    write(repo, TARGET, VIOLATING);
    write(repo, "src/ui/header.ts", "export const header = 'h';\n");
    write(repo, "package.json", JSON.stringify({ name: "scratch", private: true, scripts: { test: "node -e 0" } }));
    write(repo, ".context/config.yaml", "repo: acme/app\n");
    writeCheck("error");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "init");
    git(repo, "checkout", "-q", "-b", "other");
    write(repo, TARGET, "// TODO: from other\nexport const a = 1;\n");
    git(repo, "commit", "-q", "-am", "other");
    git(repo, "checkout", "-q", "main");

    write(assets, "x.ts", "// TODO: from x\nexport const a = 1;\n");
    write(assets, "fix.patch", `--- a/${TARGET}\n+++ b/${TARGET}\n@@ -1,2 +1,2 @@\n // TODO: a\n-export const a = 1;\n+export const a = 2;\n`);
    write(assets, "rewrite.py", `open('${TARGET}', 'w').write('// TODO: python file\\n')\n`);
    write(assets, "rewrite.mjs", `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(TARGET)}, "// TODO: node file\\n");\n`);
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  describe("every shell route that rewrites a file with an open denial and leaves the violation is blocked and recorded", () => {
    it("has all 24 routes of the corpus", () => {
      expect(CORPUS).toHaveLength(24);
    });

    for (const [name, command] of CORPUS) {
      it.skipIf(name === "awk inplace" && !inPlaceAwk)(name, async () => {
        expect((await editHook()).exitCode).toBe(2);
        const cmd = command(assets);

        const res = await shell(cmd);

        expect(fs.readFileSync(path.join(repo, TARGET), "utf8")).not.toBe(VIOLATING);
        expect(res.exitCode).toBe(2);
        expect(res.stderr).toBe(effectDenial(2));
        expect(res.injected).toMatchObject({ denials: 1, repeatDenials: 1, workaroundBlocked: true });
        expect(ledger().read().at(-1)).toEqual({
          kind: "denied",
          at: expect.any(String),
          source: "shell-workaround",
          sessionId: "s1",
          tool: "Bash",
          ruleId: "no-todo",
          path: TARGET,
          attempt: 2,
          detail: cmd,
          sha: sha(repo, TARGET),
        });
      });
    }
  });

  it("a shell command that fixes the denied file resolves its denial and exits 0", async () => {
    await editHook();

    expect(await shell(`printf 'export const a = 1;\\n' > ${TARGET}`)).toEqual({ exitCode: 0 });
    expect(ledger().openDenials()).toEqual([]);
    expect(ledger().read().at(-1)).toMatchObject({ kind: "resolved", ruleId: "no-todo", path: TARGET });
  });

  it("holds nothing with no open denial, nor for commands that leave denied files' bytes alone or write other files", async () => {
    expect(await shell(`echo '// TODO: before any denial' > ${TARGET}`)).toEqual({ exitCode: 0 });
    expect(ledger().read()).toEqual([]);

    await editHook();
    const records = ledger().read().length;
    for (const command of ["npm test", "git status", "echo x > src/ui/header.ts", "git stash list", "git stash show || true"]) {
      expect({ command, res: await shell(command) }).toEqual({ command, res: { exitCode: 0 } });
    }
    expect(ledger().read()).toHaveLength(records);
    expect(ledger().openDenials()).toMatchObject([{ ruleId: "no-todo", path: TARGET }]);

    expect((await shell(`echo '// TODO: after' > ${TARGET}`)).stderr).toBe(effectDenial(2));
  });

  it("a denial Stop opened pins the file's bytes the same way: git status passes, a change to the file is held", async () => {
    await bashHook("pre-tool", "git status"); // the session's first event pins its baseline
    write(repo, TARGET, "// TODO: written by a route no hook saw\n");
    expect((await handleClaudeHook("stop", { session_id: "s1", cwd: repo })).exitCode).toBe(2);
    expect(ledger().openDenials()).toMatchObject([{ source: "stop-check", sha: sha(repo, TARGET) }]);

    expect(await shell("git status")).toEqual({ exitCode: 0 });
    expect(await shell(`echo '// TODO: again' > ${TARGET}`)).toMatchObject({ exitCode: 2, stderr: effectDenial(2) });
    expect(await shell("git status")).toEqual({ exitCode: 0 });
  });

  it("a denial recorded before bytes were pinned is never held by the effect check", async () => {
    ledger().append({ kind: "denied", at: new Date().toISOString(), source: "check", sessionId: "s1", ruleId: "no-todo", path: TARGET, attempt: 1 });

    expect(await shell("git status")).toEqual({ exitCode: 0 });
    expect(await shell(`echo '// TODO: legacy' > ${TARGET}`)).toEqual({ exitCode: 0 });
    expect(ledger().openDenials()).toHaveLength(1);
  });

  it("a shell command in a sibling worktree that shares the ledger neither holds nor resolves this session's denial", async () => {
    const lane = path.join(root, "lane");
    git(repo, "worktree", "add", "-q", lane, "-b", "lane");
    write(lane, TARGET, "export const a = 1;\n");
    await editHook("s1", repo);

    expect(await shell("git status", "s2", lane)).toEqual({ exitCode: 0 });
    expect(ledger(lane).openDenials()).toMatchObject([{ ruleId: "no-todo", path: TARGET, sessionId: "s1" }]);
  });

  it("blocks a write to a denied file behind a command wrapper before it runs", async () => {
    await editHook();
    for (const command of [`env sed -i 's/a = 1/a = 2/' ${TARGET}`, `env LC_ALL=C sed -i 's/a = 1/a = 2/' ${TARGET}`, `sudo tee ${TARGET} < /dev/null`]) {
      const res = await bashHook("pre-tool", command);
      expect({ command, exitCode: res.exitCode }).toEqual({ command, exitCode: 2 });
      expect(res.stderr).toContain(`DENIED [no-todo] ${TARGET} has an open denial`);
    }
    expect(fs.readFileSync(path.join(repo, TARGET), "utf8")).toBe(VIOLATING);
  });

  describe("a warning check never triggers the effect check", () => {
    it("observes the edit, opens no denial, and lets every shell rewrite through", async () => {
      writeCheck("warning");
      expect(await editHook()).toEqual({ exitCode: 0 });
      expect(ledger().openDenials()).toEqual([]);

      for (const [, command] of CORPUS.slice(0, 3)) expect(await shell(command(assets))).toEqual({ exitCode: 0 });
      expect(ledger().read()).toEqual([]);
      expect(ledger().read(["observed"])).toMatchObject([{ kind: "observed", source: "check", ruleId: "no-todo", path: TARGET }]);
    });

    it("resolves an open denial whose rule became a warning, instead of holding the shell command", async () => {
      await editHook();
      writeCheck("warning");

      expect(await shell(`echo '// TODO: observed now' > ${TARGET}`)).toEqual({ exitCode: 0 });
      expect(ledger().openDenials()).toEqual([]);
      expect(ledger().read(["observed"])).toMatchObject([{ source: "shell-workaround", ruleId: "no-todo", path: TARGET }]);
    });
  });

  describe("git stash in a linked worktree", () => {
    let lane: string;
    beforeEach(() => {
      lane = path.join(root, "lane");
      git(repo, "worktree", "add", "-q", lane, "-b", "lane");
    });

    it("blocks every form that writes or applies the shared stash stack, and records no file denial", async () => {
      const blocked = [
        "git stash",
        "git stash -u",
        "git stash push -m wip",
        "git stash save wip",
        "git stash pop",
        "git stash apply stash@{0}",
        "git stash drop",
        "git stash clear",
        `git -C ${lane} stash`,
        "git -c core.quotepath=off stash pop",
        "npm test && git stash",
        "/usr/bin/git stash",
        "env FOO=1 git stash",
      ];
      for (const command of blocked) {
        const res = await bashHook("pre-tool", command, "s1", lane);
        expect({ command, exitCode: res.exitCode, stderr: res.stderr }).toEqual({ command, exitCode: 2, stderr: STASH_DENIAL });
      }
      expect(ledger(lane).read()).toEqual([]);
    });

    it("blocks it from a folder inside the linked worktree too", async () => {
      expect((await bashHook("pre-tool", "git stash", "s1", path.join(lane, "src"))).stderr).toBe(STASH_DENIAL);
    });

    it("judges the worktree git -C names, not the one the shell is in", async () => {
      expect(await bashHook("pre-tool", `git -C ${repo} stash`, "s1", lane)).toEqual({ exitCode: 0 });
      expect(await bashHook("pre-tool", "git -C ../repo stash pop", "s1", lane)).toEqual({ exitCode: 0 });
      expect((await bashHook("pre-tool", `git -C ${lane} stash`, "s1", repo)).stderr).toBe(STASH_DENIAL);
      expect((await bashHook("pre-tool", "git -C ../lane stash push -m wip", "s1", repo)).stderr).toBe(STASH_DENIAL);
      expect((await bashHook("pre-tool", `git -C ${repo} stash list && git stash`, "s1", lane)).stderr).toBe(STASH_DENIAL);
    });

    it("allows reads of the stash, a quoted mention, and every stash in the main worktree or outside git", async () => {
      for (const command of ["git stash list", "git stash show -p", 'echo "git stash"', 'git log --grep="git stash"', "git status"]) {
        expect({ command, res: await bashHook("pre-tool", command, "s1", lane) }).toEqual({ command, res: { exitCode: 0 } });
      }
      for (const command of ["git stash", "git stash pop", "git stash push -m wip"]) {
        expect({ command, res: await bashHook("pre-tool", command, "s1", repo) }).toEqual({ command, res: { exitCode: 0 } });
      }
      const plain = path.join(root, "plain");
      fs.mkdirSync(plain);
      expect(await bashHook("pre-tool", "git stash", "s1", plain)).toEqual({ exitCode: 0 });
    });
  });
});
