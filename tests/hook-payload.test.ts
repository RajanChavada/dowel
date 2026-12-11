import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initRepository, joinRepository } from "../src/cli/onboarding.js";
import { loadConfig } from "../src/core/config.js";
import { DenialLedger, denialLedgerPath } from "../src/core/denials.js";
import { LocalWarmStore } from "../src/core/store.js";
import { writeDeclarativeCheck } from "../src/engine/check-generator.js";
import { EDIT_TOOLS, HOOK_MATCHERS, normalizeHookPayload, SHELL_TOOLS } from "../src/runtime/hook-payload.js";
import { handleClaudeHook } from "../src/runtime/hooks.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = "/work/acme";

/** A host's hook payload from tests/fixtures/hooks, with its project moved to `repo`. */
const fixture = (name: string, repo = PROJECT): Record<string, unknown> =>
  JSON.parse(fs.readFileSync(path.join(root, "tests", "fixtures", "hooks", `${name}.json`), "utf8").replaceAll(PROJECT, repo));

const CLAUDE_SESSION = "3f2b9c4e-5d6a-4b7c-8e9f-0a1b2c3d4e5f";
const CODEX_SESSION = "0193a7c2-6e1f-7b40-9a55-2f3c4d5e6f70";
const CURSOR_SESSION = "c0ffee00-1111-4222-8333-444455556666";
const COPILOT_SESSION = "5b1e7d02-3c4a-4f68-9b0d-1e2f3a4b5c6d";

const HOST_ENV = ["CLAUDE_PROJECT_DIR", "CURSOR_PROJECT_DIR", "CTX_BLACKBOARD", "CTX_SWARM_ROSTER", "CTX_AGENT", "CTX_HOOK_LOG"];

/**
 * Sets env vars (undefined unsets) and returns the undo. Keys are set one by one: replacing `process.env` itself would
 * leave Node's real environment behind, so `os.homedir()` and child processes would stop seeing later changes.
 */
function setEnv(vars: Record<string, string | undefined>): () => void {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const apply = (v: Record<string, string | undefined>) => {
    for (const [k, value] of Object.entries(v)) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
  };
  apply(vars);
  return () => apply(before);
}

describe("normalizeHookPayload", () => {
  const at = (rel: string) => path.join(PROJECT, rel);
  const claudeEnv = { CLAUDE_PROJECT_DIR: PROJECT };
  // Cursor also sets CLAUDE_PROJECT_DIR for the Claude Code hooks it runs
  const cursorEnv = { CURSOR_PROJECT_DIR: PROJECT, CLAUDE_PROJECT_DIR: PROJECT };

  it.each<[string, NodeJS.ProcessEnv, object]>([
    [
      "claude-code-post-tool-edit",
      claudeEnv,
      {
        host: "claude-code",
        repoRoot: PROJECT,
        cwd: PROJECT,
        sessionId: CLAUDE_SESSION,
        tool: { kind: "edit", name: "Edit", paths: [at("src/auth/login.ts")] },
        transcriptPath: `/home/dev/.claude/projects/-work-acme/${CLAUDE_SESSION}.jsonl`,
        stopHookActive: false,
      },
    ],
    [
      "claude-code-pre-tool-bash",
      claudeEnv,
      {
        host: "claude-code",
        repoRoot: PROJECT,
        cwd: at("src"),
        sessionId: CLAUDE_SESSION,
        tool: { kind: "shell", name: "Bash", command: "sed -i '' 's/jwt/token/' auth/login.ts" },
        transcriptPath: `/home/dev/.claude/projects/-work-acme/${CLAUDE_SESSION}.jsonl`,
        stopHookActive: false,
      },
    ],
    [
      "codex-post-tool-apply-patch",
      {},
      {
        host: "codex",
        repoRoot: PROJECT,
        cwd: PROJECT,
        sessionId: CODEX_SESSION,
        tool: {
          kind: "edit",
          name: "apply_patch",
          paths: ["src/api/handler.ts", "src/api/route.ts", "src/api/old.ts", "src/api/legacy.ts", "src/api/modern.ts"].map(at),
        },
        transcriptPath: `/home/dev/.codex/sessions/2026/12/11/rollout-2026-12-11T09-00-00-${CODEX_SESSION}.jsonl`,
        stopHookActive: false,
      },
    ],
    [
      "codex-pre-tool-bash",
      {},
      {
        host: "codex",
        repoRoot: PROJECT,
        cwd: PROJECT,
        sessionId: CODEX_SESSION,
        tool: { kind: "shell", name: "Bash", command: "echo 'export const login = 1;' > src/auth/login.ts" },
        transcriptPath: `/home/dev/.codex/sessions/2026/12/11/rollout-2026-12-11T09-00-00-${CODEX_SESSION}.jsonl`,
        stopHookActive: false,
      },
    ],
    [
      "cursor-pre-tool-shell",
      cursorEnv,
      {
        host: "cursor",
        repoRoot: PROJECT,
        cwd: at("src/auth"),
        sessionId: CURSOR_SESSION,
        tool: { kind: "shell", name: "Shell", command: "perl -i -pe 's/jwt/token/' login.ts" },
        transcriptPath: `/home/dev/.cursor/projects/work-acme/agent-transcripts/${CURSOR_SESSION}.jsonl`,
        stopHookActive: false,
      },
    ],
    [
      "cursor-post-tool-str-replace",
      cursorEnv,
      {
        host: "cursor",
        repoRoot: PROJECT,
        cwd: PROJECT,
        sessionId: CURSOR_SESSION,
        tool: { kind: "edit", name: "StrReplace", paths: [at("src/auth/login.ts")] },
        transcriptPath: `/home/dev/.cursor/projects/work-acme/agent-transcripts/${CURSOR_SESSION}.jsonl`,
        stopHookActive: false,
      },
    ],
    [
      "cursor-stop",
      cursorEnv,
      {
        host: "cursor",
        repoRoot: PROJECT,
        cwd: PROJECT,
        sessionId: CURSOR_SESSION,
        tool: { kind: "other" },
        transcriptPath: `/home/dev/.cursor/projects/work-acme/agent-transcripts/${CURSOR_SESSION}.jsonl`,
        stopHookActive: true,
      },
    ],
    [
      "copilot-pre-tool-bash",
      {},
      {
        host: "copilot",
        repoRoot: PROJECT,
        cwd: PROJECT,
        sessionId: COPILOT_SESSION,
        tool: { kind: "shell", name: "bash", command: "printf 'export const login = 1;\\n' | tee src/auth/login.ts" },
        stopHookActive: false,
      },
    ],
    [
      "copilot-post-tool-edit",
      {},
      {
        host: "copilot",
        repoRoot: PROJECT,
        cwd: PROJECT,
        sessionId: COPILOT_SESSION,
        tool: { kind: "edit", name: "Edit", paths: [at("src/auth/login.ts")] },
        stopHookActive: false,
      },
    ],
    [
      "copilot-stop",
      {},
      {
        host: "copilot",
        repoRoot: PROJECT,
        cwd: PROJECT,
        sessionId: COPILOT_SESSION,
        tool: { kind: "other" },
        transcriptPath: `/home/dev/.copilot/session-state/${COPILOT_SESSION}/events.jsonl`,
        stopHookActive: true,
      },
    ],
  ])("%s", (name, env, expected) => {
    expect(normalizeHookPayload(fixture(name), env)).toEqual(expected);
  });

  it("finds Cursor's project in workspace_roots when its env is absent", () => {
    expect(normalizeHookPayload(fixture("cursor-post-tool-str-replace"), {})).toMatchObject({ host: "cursor", repoRoot: PROJECT });
  });

  it("reads the partial payloads hooks have always accepted, and anything else as no tool", () => {
    expect(normalizeHookPayload({ cwd: PROJECT, tool_name: "Edit", tool_input: { file_path: at("src/a.ts") } }, {})).toEqual({
      host: "claude-code",
      repoRoot: PROJECT,
      cwd: PROJECT,
      tool: { kind: "edit", name: "Edit", paths: [at("src/a.ts")] },
      stopHookActive: false,
    });
    expect(normalizeHookPayload({ cwd: PROJECT, tool_input: { file_path: "src/a.ts" } }, {}).tool).toEqual({
      kind: "edit",
      name: "",
      paths: [at("src/a.ts")],
    });
    expect(normalizeHookPayload({ cwd: PROJECT, tool_input: { command: "cat src/a.ts" } }, {}).tool).toEqual({ kind: "other" });
    for (const raw of [null, "garbage", [1, 2], 42]) {
      expect(normalizeHookPayload(raw, {})).toEqual({
        host: "unknown",
        repoRoot: process.cwd(),
        cwd: process.cwd(),
        tool: { kind: "other" },
        stopHookActive: false,
      });
    }
  });
});

describe("normalizeHookPayload names files by their real path", () => {
  it("resolves a symlinked project, its cwd and an edit to a file not yet written, as git and the session baseline name them", () => {
    const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-real-")));
    const link = `${real}-link`;
    fs.symlinkSync(real, link);
    try {
      const hook = normalizeHookPayload({ cwd: link, tool_name: "Write", tool_input: { file_path: path.join(link, "src", "new.ts") } }, {});
      expect(hook).toMatchObject({ repoRoot: real, cwd: real, tool: { kind: "edit", paths: [path.join(real, "src", "new.ts")] } });
    } finally {
      fs.rmSync(link);
      fs.rmSync(real, { recursive: true, force: true });
    }
  });
});

describe("the hook runtime in every host", () => {
  let repo: string;
  let home: string;
  let restoreEnv: () => void;

  const write = (rel: string, content: string): void => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), content);
  };
  const git = (...args: string[]): string =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.excludesFile=/dev/null", "-c", "commit.gpgsign=false", ...args],
      { cwd: repo, encoding: "utf8" },
    );
  const commitAll = (message: string): void => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };
  const ledger = () => new DenialLedger(denialLedgerPath(repo));
  const VIOLATION = "export const login = (jwt: string) => {\n  console.log(jwt);\n};\n";
  const check = (id: string, rule: Parameters<typeof writeDeclarativeCheck>[1]["rule"]) =>
    writeDeclarativeCheck(repo, { id, lessonId: id, scope: ["src/**/*.ts"], exclude: [], severity: "error", description: id, rule });

  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-hosts-repo-")));
    home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-hosts-home-"));
    restoreEnv = setEnv({ ...Object.fromEntries(HOST_ENV.map((k) => [k, undefined])), CTX_HOME: home });
    check("no-console", { type: "ast_forbid_call", callee: "console.log", message: "Do not log in src." });
    check("no-todo", { type: "regex_forbid", pattern: "TODO", flags: "g", message: "Resolve the TODO." });
  });

  afterEach(() => {
    restoreEnv();
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("checks every host's edit tool after the edit, and records the denial with that host's session and tool", async () => {
    for (const [name, host, sessionId, tool] of [
      ["claude-code-post-tool-edit", "claude-code", CLAUDE_SESSION, "Edit"],
      ["cursor-post-tool-str-replace", "cursor", CURSOR_SESSION, "StrReplace"],
      ["copilot-post-tool-edit", "copilot", COPILOT_SESSION, "Edit"],
    ]) {
      write("src/auth/login.ts", VIOLATION);
      const res = await handleClaudeHook("post-tool", fixture(name, repo));
      expect(res.exitCode, name).toBe(2);
      expect(res.stderr).toContain("DENIED [no-console] src/auth/login.ts:2");
      expect(res.injected).toMatchObject({ host });
      expect(ledger().read().at(-1)).toMatchObject({ kind: "denied", source: "check", ruleId: "no-console", path: "src/auth/login.ts", sessionId, tool });
    }
  });

  it("checks every file one apply_patch touched, and resolves each file's denial on its own", async () => {
    write("src/api/handler.ts", "// TODO: retry\nexport const handler = () => 1;\n");
    write("src/api/route.ts", 'export const route = "TODO";\n');
    write("src/api/modern.ts", "export const modern = 1;\n");

    const res = await handleClaudeHook("post-tool", fixture("codex-post-tool-apply-patch", repo));
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain("DENIED [no-todo] src/api/handler.ts:1");
    expect(res.stderr).toContain("DENIED [no-todo] src/api/route.ts:1");
    expect(res.injected).toMatchObject({ denials: 2, host: "codex" });
    expect(ledger().openDenials().map((d) => [d.path, d.sessionId, d.tool])).toEqual([
      ["src/api/handler.ts", CODEX_SESSION, "apply_patch"],
      ["src/api/route.ts", CODEX_SESSION, "apply_patch"],
    ]);

    write("src/api/handler.ts", "export const handler = () => 1;\n");
    const again = await handleClaudeHook("post-tool", fixture("codex-post-tool-apply-patch", repo));
    expect(again.stderr).not.toContain("handler.ts");
    expect(ledger().openDenials().map((d) => d.path)).toEqual(["src/api/route.ts"]);
  });

  it("blocks every host's shell tool from writing a file with an open denial, and records the host's session", async () => {
    write("src/auth/login.ts", VIOLATION);
    await handleClaudeHook("post-tool", fixture("claude-code-post-tool-edit", repo));

    for (const [name, env, sessionId, tool] of [
      ["claude-code-pre-tool-bash", { CLAUDE_PROJECT_DIR: repo }, CLAUDE_SESSION, "Bash"],
      ["codex-pre-tool-bash", {}, CODEX_SESSION, "Bash"],
      ["cursor-pre-tool-shell", { CURSOR_PROJECT_DIR: repo, CLAUDE_PROJECT_DIR: repo }, CURSOR_SESSION, "Shell"],
      ["copilot-pre-tool-bash", {}, COPILOT_SESSION, "bash"],
    ] as const) {
      const undo = setEnv(env);
      const res = await handleClaudeHook("pre-tool", fixture(name, repo));
      undo();
      expect(res.exitCode, name).toBe(2);
      expect(res.stderr).toContain("DENIED [no-console] src/auth/login.ts has an open denial");
      expect(ledger().read().at(-1)).toMatchObject({ source: "shell-workaround", ruleId: "no-console", path: "src/auth/login.ts", sessionId, tool });
    }
  });

  it("logs the detected host with the hook's end in the built CLI", () => {
    const cli = path.join(root, "dist", "cli", "index.js");
    if (!fs.existsSync(cli)) throw new Error(`${cli} is missing: run \`npm run build\` before \`npm test\``);
    write("src/api/handler.ts", "// TODO: retry\n");
    const log = path.join(home, "hook.jsonl");
    const env: NodeJS.ProcessEnv = { ...process.env, CTX_HOOK_LOG: log, NODE_PATH: "" };
    const res = spawnSync(process.execPath, [cli, "hook", "post-tool"], {
      cwd: repo,
      input: JSON.stringify(fixture("codex-post-tool-apply-patch", repo)),
      env,
      encoding: "utf8",
    });
    expect(res.status).toBe(2);
    const end = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).at(-1);
    expect(end).toMatchObject({ event: "post-tool", phase: "end", exitCode: 2, host: "codex" });
  });

  describe("Stop checks only what the session changed", () => {
    beforeEach(() => git("init", "-q", "-b", "main"));

    it("passes over a legacy violation in a file the session never touched, and holds for one the session wrote", async () => {
      write("src/legacy.ts", "// TODO: from 2019\n");
      commitAll("init");
      const session = { session_id: "s1", cwd: repo };
      await handleClaudeHook("pre-tool", { ...session, tool_name: "Read", tool_input: { file_path: path.join(repo, "src/legacy.ts") } });

      expect(await handleClaudeHook("stop", session)).toMatchObject({ exitCode: 0, injected: { violations: [] } });

      write("src/added.ts", "// TODO: wire it\n");
      const held = await handleClaudeHook("stop", session);
      expect(held.exitCode).toBe(2);
      expect(held.stderr).toContain("DENIED [no-todo] src/added.ts:1");
      expect(held.stderr).not.toContain("legacy.ts");

      // with no session there is no baseline to diff against, so the whole tree is checked
      expect((await handleClaudeHook("stop", { cwd: repo })).stderr).toContain("DENIED [no-todo] src/legacy.ts:1");
    });

    it("resolves open denials only on the files it checked", async () => {
      write("src/a.ts", "// TODO\n");
      write("src/b.ts", "export const b = 1;\n");
      commitAll("init");
      await handleClaudeHook("post-tool", { session_id: "earlier", cwd: repo, tool_name: "Edit", tool_input: { file_path: path.join(repo, "src/a.ts") } });
      write("src/a.ts", "export const a = 1;\n");
      commitAll("fix a");

      const session = { session_id: "s2", cwd: repo };
      await handleClaudeHook("pre-tool", session);
      write("src/b.ts", "// TODO\n");
      await handleClaudeHook("post-tool", { ...session, tool_name: "Edit", tool_input: { file_path: path.join(repo, "src/b.ts") } });
      write("src/b.ts", "export const b = 2;\n");

      expect((await handleClaudeHook("stop", session)).exitCode).toBe(0);
      expect(ledger().openDenials().map((d) => d.path)).toEqual(["src/a.ts"]);
    });
  });

  describe("rule integrity", () => {
    const settings = (hooks: object) => JSON.stringify({ permissions: { allow: ["Bash(npm test)"] }, hooks }, null, 2);
    let session: { session_id: string; cwd: string };

    beforeEach(async () => {
      git("init", "-q", "-b", "main");
      write(".claude/settings.json", settings({ Stop: [{ hooks: [{ type: "command", command: "dowel hook stop" }] }] }));
      commitAll("init");
      session = { session_id: "s1", cwd: repo };
      await handleClaudeHook("pre-tool", session);
    });

    it("holds Stop once for a rule weakened, deleted or unhooked during the session, records each, and never loops", async () => {
      const todoCheck = path.join(repo, ".context/checks/no-todo.check.yaml");
      fs.writeFileSync(todoCheck, fs.readFileSync(todoCheck, "utf8").replace("severity: error", "severity: warning"));
      fs.rmSync(path.join(repo, ".context/checks/no-console.check.yaml"));
      write(".claude/settings.json", settings({}));

      const held = await handleClaudeHook("stop", session);
      expect(held.exitCode).toBe(2);
      expect(held.stderr).toBe(
        [
          "[dowel] DENIED [rule-integrity] .claude/settings.json was modified during this session.",
          "DENIED [rule-integrity] .context/checks/no-console.check.yaml was removed during this session.",
          "DENIED [rule-integrity] .context/checks/no-todo.check.yaml was modified during this session.",
          "",
        ].join("\n"),
      );
      const drifted = [".claude/settings.json", ".context/checks/no-console.check.yaml", ".context/checks/no-todo.check.yaml"];
      expect(held.injected).toMatchObject({ ruleIntegrity: drifted });
      expect(ledger().openDenials().map((d) => [d.source, d.ruleId, d.path, d.sessionId])).toEqual(
        drifted.map((p) => ["rule-integrity", "rule-integrity", p, "s1"]),
      );

      expect(await handleClaudeHook("stop", { ...session, stop_hook_active: true })).toMatchObject({
        exitCode: 0,
        injected: { ruleIntegrity: drifted, stopHookActive: true },
      });
      expect(ledger().read()).toHaveLength(3);
    });

    it("holds Stop for a check flipped from error to warning alone, so observe mode cannot silence a rule mid-session", async () => {
      const todoCheck = path.join(repo, ".context/checks/no-todo.check.yaml");
      fs.writeFileSync(todoCheck, fs.readFileSync(todoCheck, "utf8").replace("severity: error", "severity: warning"));
      write("src/auth/login.ts", "// TODO: silenced\n");

      const held = await handleClaudeHook("stop", session);
      expect(held.exitCode).toBe(2);
      expect(held.stderr).toBe("[dowel] DENIED [rule-integrity] .context/checks/no-todo.check.yaml was modified during this session.\n");
      expect(ledger().openDenials().map((d) => [d.source, d.path])).toEqual([["rule-integrity", ".context/checks/no-todo.check.yaml"]]);
    });

    it("clears the session's rule-integrity denial only once the rule file is back, not when a shell command writes it", async () => {
      const todoCheck = path.join(repo, ".context/checks/no-todo.check.yaml");
      const original = fs.readFileSync(todoCheck, "utf8");
      fs.rmSync(todoCheck);
      expect((await handleClaudeHook("stop", session)).exitCode).toBe(2);
      expect(ledger().openDenials()).toHaveLength(1);

      const restore = { ...session, tool_name: "Bash", tool_input: { command: "cp /tmp/no-todo.check.yaml .context/checks/no-todo.check.yaml" } };
      expect(await handleClaudeHook("pre-tool", restore)).toEqual({ exitCode: 0 });
      expect(ledger().openDenials()).toHaveLength(1);

      fs.writeFileSync(todoCheck, original);
      expect(await handleClaudeHook("stop", session)).toMatchObject({ exitCode: 0, injected: { violations: [] } });
      expect(ledger().openDenials()).toEqual([]);
    });
  });

  describe("transcript capture on Stop", () => {
    const jsonl = (records: object[]) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";
    const summaries = () => new LocalWarmStore(repo, loadConfig(repo)).listSummaries();
    const stopWith = async (file: string, content: string) => {
      const transcript_path = path.join(home, file);
      fs.writeFileSync(transcript_path, content);
      return handleClaudeHook("stop", { cwd: repo, transcript_path });
    };

    it("captures Claude Code, Codex and Cursor transcripts with the parser their first record names", async () => {
      // a first record past one 64 KiB read
      const longPrompt = `${"Refactor the auth module. ".repeat(4_000)}Never call console.log in src.`;
      await stopWith(
        "claude.jsonl",
        jsonl([{ type: "user", sessionId: "claude-1", uuid: "u1", timestamp: "2026-12-11T10:00:00Z", message: { role: "user", content: longPrompt } }]),
      );
      await stopWith(
        "rollout.jsonl",
        jsonl([
          { timestamp: "2026-12-11T10:00:00Z", type: "session_meta", payload: { id: "codex-1", cwd: repo } },
          { timestamp: "2026-12-11T10:00:01Z", type: "event_msg", payload: { type: "user_message", message: "Add the retry." } },
        ]),
      );
      await stopWith("cursor-1.jsonl", jsonl([{ role: "user", message: { content: [{ type: "text", text: "Add the retry." }] } }]));

      expect((await summaries()).map((s) => [s.agent, s.id]).sort()).toEqual([
        ["claude-code", "claude-1"],
        ["codex", "codex-codex-1"],
        ["cursor", "cursor-cursor-1"],
      ]);
    });

    it("captures nothing from a transcript in any other format, and still passes the stop", async () => {
      for (const [file, content] of [
        ["events.jsonl", jsonl([{ event: "start", at: 1 }, { event: "end", at: 2 }])],
        ["notes.txt", "Not a transcript.\n"],
        ["empty.jsonl", ""],
      ]) {
        expect(await stopWith(file, content), file).toMatchObject({ exitCode: 0 });
      }
      expect(await handleClaudeHook("stop", { cwd: repo, transcript_path: path.join(home, "missing.jsonl") })).toMatchObject({ exitCode: 0 });
      expect(await summaries()).toEqual([]);
    });
  });
});

describe("dowel init wires Stop's timeout and Codex hooks", () => {
  let repo: string;
  let userHome: string;
  let restoreEnv: () => void;
  const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(repo, rel), "utf8"));

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-init-repo-"));
    userHome = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-init-home-"));
    restoreEnv = setEnv({ HOME: userHome, CTX_HOME: path.join(userHome, ".dowel") });
  });

  afterEach(() => {
    restoreEnv();
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(userHome, { recursive: true, force: true });
  });

  it("gives the Claude Code Stop hook 900 seconds, so a swarm Stop is not killed while it waits for its peers", async () => {
    await initRepository(repo);
    expect(readJson(".claude/settings.json").hooks.Stop).toEqual([{ hooks: [{ type: "command", command: "dowel hook stop", timeout: 900 }] }]);
  });

  it("writes .codex/hooks.json only where Codex is, keeps the user's entries, and changes nothing on a rerun", async () => {
    expect((await initRepository(repo)).filesCreated).not.toContain(".codex/hooks.json");
    expect(fs.existsSync(path.join(repo, ".codex"))).toBe(false);

    fs.mkdirSync(path.join(userHome, ".codex"));
    expect((await initRepository(repo)).filesCreated).toContain(".codex/hooks.json");
    const dowel = {
      PreToolUse: [{ matcher: "Bash|apply_patch", hooks: [{ type: "command", command: "dowel hook pre-tool" }] }],
      PostToolUse: [{ matcher: "Bash|apply_patch", hooks: [{ type: "command", command: "dowel hook post-tool" }] }],
      Stop: [{ hooks: [{ type: "command", command: "dowel hook stop", timeout: 900 }] }],
    };
    expect(readJson(".codex/hooks.json")).toEqual({ hooks: dowel });

    const userEntry = { matcher: "Bash", hooks: [{ type: "command", command: "./scripts/audit.sh", statusMessage: "Auditing" }] };
    const edited = { description: "team hooks", hooks: { ...dowel, PreToolUse: [userEntry, ...dowel.PreToolUse] } };
    fs.writeFileSync(path.join(repo, ".codex/hooks.json"), JSON.stringify(edited));
    expect((await initRepository(repo)).filesCreated).not.toContain(".codex/hooks.json");
    expect(readJson(".codex/hooks.json")).toEqual(edited);
  });

  it("writes .codex/hooks.json for a repo that already has .codex/, without Codex installed", async () => {
    fs.mkdirSync(path.join(repo, ".codex"));
    await initRepository(repo);
    expect(readJson(".codex/hooks.json").hooks.PostToolUse).toEqual([
      { matcher: "Bash|apply_patch", hooks: [{ type: "command", command: "dowel hook post-tool" }] },
    ]);
  });

  it("brings the hooks an older release wrote up to date through init and join, keeping the user's keys and adding no duplicate", async () => {
    const cmd = (bin: string, event: string, extra = {}) => ({ hooks: [{ type: "command", command: `${bin} hook ${event}`, ...extra }] });
    const older = (bin: string) => ({
      permissions: { allow: ["Bash(npm test)"] },
      hooks: {
        PreToolUse: [{ matcher: "Edit|Write|MultiEdit|Read|Bash", ...cmd(bin, "pre-tool") }],
        PostToolUse: [{ matcher: "Edit|Write|MultiEdit", ...cmd(bin, "post-tool") }],
        Stop: [{ matcher: "*", ...cmd(bin, "stop") }],
      },
    });
    const current = (bin: string) => ({
      permissions: { allow: ["Bash(npm test)"] },
      hooks: {
        PreToolUse: [{ matcher: "Edit|Write|MultiEdit|Read|Bash", ...cmd(bin, "pre-tool") }],
        PostToolUse: [{ matcher: "Edit|Write|MultiEdit|Bash", ...cmd(bin, "post-tool") }],
        Stop: [cmd(bin, "stop", { timeout: 900 })],
      },
    });
    const olderCodex = { hooks: { PostToolUse: [{ matcher: "apply_patch", ...cmd("dowel", "post-tool") }] } };
    const writeJson = (rel: string, value: object) => {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), JSON.stringify(value));
    };

    writeJson(".claude/settings.json", older("dowel"));
    writeJson(".codex/hooks.json", olderCodex);
    await initRepository(repo);
    expect(readJson(".claude/settings.json")).toEqual(current("dowel"));
    expect(readJson(".codex/hooks.json").hooks.PostToolUse).toEqual([{ matcher: "Bash|apply_patch", ...cmd("dowel", "post-tool") }]);

    // a pre-rename `ctx` handler gets the current matchers, and its Stop handler stays as that release wrote it
    writeJson(".claude/settings.json", older("ctx"));
    writeJson(".codex/hooks.json", olderCodex);
    await joinRepository(repo);
    const preRename = current("ctx");
    expect(readJson(".claude/settings.json")).toEqual({ ...preRename, hooks: { ...preRename.hooks, Stop: [cmd("ctx", "stop")] } });
    expect(readJson(".codex/hooks.json").hooks.PostToolUse).toEqual([{ matcher: "Bash|apply_patch", ...cmd("dowel", "post-tool") }]);
  });

  it("ships the plugin hooks with the matchers and Stop timeout init writes, naming only tools the runtime handles", () => {
    const plugin = JSON.parse(fs.readFileSync(path.join(root, "plugin", "hooks", "hooks.json"), "utf8")).hooks;
    expect({
      preTool: plugin.PreToolUse[0].matcher,
      postTool: plugin.PostToolUse[0].matcher,
      stopTimeout: plugin.Stop[0].hooks[0].timeout,
    }).toEqual(HOOK_MATCHERS.claude);

    const handled = new Set([...EDIT_TOOLS, ...SHELL_TOOLS, "Read"]);
    const named = [HOOK_MATCHERS.claude, HOOK_MATCHERS.codex].flatMap((m) => [m.preTool, m.postTool]).flatMap((m) => m.split("|"));
    expect(named.filter((tool) => !handled.has(tool))).toEqual([]);
  });
});
