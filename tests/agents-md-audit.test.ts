import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { auditRepo, formatAuditReport, type AuditFinding, type AuditReport } from "../src/engine/audit.js";
import { loadAllChecks, writeDeclarativeCheck } from "../src/engine/check-generator.js";
import { DeclarativeCheckSchema, estimateTokens } from "../src/core/schemas.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const builtCli = path.join(root, "dist", "cli", "index.js");
const JS_SCOPE = ["**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}"];

describe("dowel audit of agent instruction files", () => {
  const dirs: string[] = [];
  const tmpDir = (prefix: string): string => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };

  /** A repo with `files` on disk, tracked by git unless `git` is false. */
  const scratch = (files: Record<string, string>, { git = true } = {}): string => {
    const dir = tmpDir("dowel-audit-");
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
    }
    if (git) {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      execFileSync("git", ["add", "-A"], { cwd: dir });
    }
    return dir;
  };

  const run = (cli: string, args: string[], cwd: string) =>
    spawnSync(process.execPath, [cli, ...args], { cwd, env: { ...process.env, CTX_HOME: tmpDir("dowel-audit-home-"), NODE_PATH: "" }, encoding: "utf8" });

  const findings = (report: AuditReport, kind: AuditFinding["kind"]) => report.findings.filter((f) => f.kind === kind);
  const candidate = (report: AuditReport, id: string) => {
    const found = report.findings.find((f) => f.candidate?.id === id);
    if (!found) throw new Error(`no candidate ${id} among ${report.findings.map((f) => f.candidate?.id ?? f.kind).join(", ")}`);
    return found;
  };

  beforeAll(() => {
    if (!fs.existsSync(builtCli)) throw new Error(`${builtCli} is missing: run \`npm run build\` before \`npm test\``);
  });

  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  describe("discovery and token cost", () => {
    it("reads AGENTS.md, CLAUDE.md, Cursor rules in name order and Copilot instructions, counting a symlinked CLAUDE.md once", async () => {
      const dir = scratch({
        "AGENTS.md": "# Agents\n\nRun the type checker before you commit.\n",
        ".cursor/rules/b-style.mdc": "---\ndescription: house style\nalwaysApply: true\n---\nKeep functions small and named for what they do.\n",
        ".cursor/rules/a-react.mdc": "---\nglobs: src/**/*.tsx\nalwaysApply: false\n---\nPrefer function components with typed props.\n",
        ".cursor/rules/notes.txt": "not a rule file",
        ".github/copilot-instructions.md": "Follow the formatter settings checked into the repo.\n",
      });
      fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));

      const report = await auditRepo(dir);

      expect(report.files.map((f) => [f.file, f.everyTurn])).toEqual([
        ["AGENTS.md", true],
        [".cursor/rules/a-react.mdc", false],
        [".cursor/rules/b-style.mdc", true],
        [".github/copilot-instructions.md", true],
      ]);
      const scoped = report.files[1];
      expect(scoped.estTokens).toBeGreaterThan(0);
      const everyTurnTokens = report.files.filter((f) => f.everyTurn).reduce((sum, f) => sum + f.estTokens, 0);
      expect(report.totalTokens).toBe(everyTurnTokens);
      expect(report.findings).toEqual([]);

      const text = formatAuditReport(report).split("\n");
      expect(text).toContain(`.cursor/rules/a-react.mdc: ${scoped.estTokens} tokens when applied, no findings`);
      expect(text.at(-1)).toBe(`Total: ${everyTurnTokens} tokens/turn across 4 files (3 loaded every turn)`);
    });

    it("says what it looked for when a repo has no instruction files", async () => {
      const report = await auditRepo(scratch({ "src/index.ts": "export {};\n" }));
      expect(report).toEqual({ files: [], totalTokens: 0, findings: [] });
      expect(formatAuditReport(report)).toBe("No agent instruction files found (AGENTS.md, CLAUDE.md, .cursor/rules/*.mdc, .github/copilot-instructions.md).");
    });
  });

  describe("broken paths", () => {
    it("reports backticked paths that do not exist, on the line they are written", async () => {
      const dir = scratch({
        "AGENTS.md": [
          "# Layout",
          "",
          "The entry point is `src/index.ts` and helpers live in `src/lib/`.",
          "Config parsing lives in",
          "`src/config/loader.ts` for now.",
          "See `scripts/release.sh:12` and `docs/archive/` for history.",
        ].join("\n"),
        "src/index.ts": "export {};\n",
        "src/lib/util.ts": "export {};\n",
      });

      const report = await auditRepo(dir);

      expect(findings(report, "broken_path").map((f) => [f.line, f.text])).toEqual([
        [5, "src/config/loader.ts"],
        [6, "scripts/release.sh:12"],
        [6, "docs/archive/"],
      ]);
    });

    it("ignores URLs, packages, globs, placeholders, flags, product names, prose about absent files and anything outside prose", async () => {
      const dir = scratch({
        "AGENTS.md": [
          "# Conventions",
          "",
          "- Docs: https://example.com/guide/setup.ts and `https://example.com/a.ts`.",
          "- Install `@acme/ui` and `@types/node`.",
          "- Lint `src/**/*.ts` and `packages/*/package.json`.",
          "- Name files `<feature>.ts` or `${name}.test.ts`; see `path/to/file.ts` and `your-module.ts`.",
          "- Pass `--config=tsconfig.build.json` or `-p tsconfig.app.json`.",
          "- Requires `Node.js` 22 and `Next.js`.",
          "- Upstream lives at `github.com/acme/tools`.",
          "- Build output goes to `build/bundle.js`.",
          "- Shared helpers are in `src/util.ts`; the entry is `index.ts`.",
          "- Call `useEffect`, run `npm test`, and read `../shared/setup.ts`.",
          "- There is no `CLAUDE.local.md` here, and `src/old-api.ts` was removed.",
          "- The server writes `state.json` on shutdown.",
          "<!-- `src/commented-out.ts` -->",
          "",
          "```ts",
          'import x from "src/fenced.ts";',
          "// `src/fenced-in-comment.ts`",
          "```",
          "",
          "Still stale: `src/really-missing.ts`.",
        ].join("\n"),
        ".gitignore": "build/\n",
        ".github/copilot-instructions.md": "CI is defined in `workflows/ci.yml`.\n",
        ".github/workflows/ci.yml": "on: push\n",
        "packages/core/package.json": '{ "name": "@acme/core" }\n',
        "packages/core/src/util.ts": "export {};\n",
        "packages/core/src/index.ts": "export {};\n",
      });

      const report = await auditRepo(dir);

      expect(findings(report, "broken_path").map((f) => [f.file, f.line, f.text])).toEqual([["AGENTS.md", 22, "src/really-missing.ts"]]);
    });
  });

  describe("broken paths that are samples, patterns or one-word names", () => {
    it("passes over elided, sample, forbidden and pattern paths and one-word names, and still reports anchored names, root files and stale paths", async () => {
      const dir = scratch({
        "AGENTS.md": [
          "# Layout",
          "",
          "- Map `node_modules/astro/dist/...` to `packages/astro/src/...`.",
          "- Name branches without prefixes such as `feat/` or `fix/`.",
          "- Do not create flat files like `src/providers/openai.ts`.",
          "- Never: Recreate `src/generated/api`.",
          "- Skills use `skill-name/SKILL.md`; services sit in `src/services/MyService.ts`.",
          "- Source files: `src/kebab-case.ts`.",
          "- An entry is a new file in `.changelog/`, as in `close-socket.md`, in its `server.json` format.",
          "- Client components load from `exports/client/index.js`.",
          "- Lint rules live in `.oxlintrc.json`; see `./setup.ts` and `CONTRIBUTING.md`.",
          "- Workflow constants: `packages/workflows/lib/constants.ts`.",
        ].join("\n"),
        "packages/core/src/exports/client/index.ts": "export {};\n",
        "src/index.ts": "export {};\n",
      });

      const report = await auditRepo(dir);

      expect(findings(report, "broken_path").map((f) => [f.line, f.text])).toEqual([
        [11, ".oxlintrc.json"],
        [11, "./setup.ts"],
        [11, "CONTRIBUTING.md"],
        [12, "packages/workflows/lib/constants.ts"],
      ]);
    });
  });

  describe("missing scripts", () => {
    it("reports run commands whose script no package.json defines", async () => {
      const dir = scratch({
        "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"], scripts: { build: "tsc", test: "vitest" } }),
        "packages/web/package.json": JSON.stringify({ name: "web", scripts: { dev: "vite" } }),
        "AGENTS.md": [
          "Run `npm run build` and `npm run test`, then `pnpm run dev` inside packages/web.",
          "Before pushing, run `yarn run lint:fix`.",
          "Start the worker with `bun run src/worker.ts`.",
          "Use `npm run env` to see the environment npm passes to scripts.",
          "Pick npm run <script> for anything else, or npm run the whole suite.",
          "Deploy with `bun run deploy`.",
          "",
          "```sh",
          "npm run fenced-only",
          "```",
        ].join("\n"),
      });

      const report = await auditRepo(dir);

      expect(findings(report, "missing_script").map((f) => [f.line, f.text])).toEqual([
        [2, "yarn run lint:fix"],
        [6, "bun run deploy"],
      ]);
    });

    it("does not judge run commands in a repo without a package.json", async () => {
      const report = await auditRepo(scratch({ "AGENTS.md": "Run `npm run build` first.\n", "main.py": "print(1)\n" }));
      expect(findings(report, "missing_script")).toEqual([]);
    });
  });

  describe("duplicate rules", () => {
    it("reports a rule repeated in another file, however it is marked up or wrapped, and nothing within one file", async () => {
      const dir = scratch({
        "AGENTS.md": [
          "# Rules",
          "",
          "- **Always** run the type checker before you commit.",
          "- Keep PRs small.",
          "- Prefer composition over inheritance in new modules.",
          "- Prefer composition over inheritance in new modules.",
          "<!-- Write tests for every bug fix you land. -->",
        ].join("\n"),
        ".cursor/rules/style.mdc": [
          "---",
          "alwaysApply: true",
          "---",
          "# Rules",
          "",
          "1. Always run the type checker",
          "   before you commit;",
          "* Keep PRs small.",
          "",
          "Write tests for every bug fix you land.",
        ].join("\n"),
      });

      const report = await auditRepo(dir);

      expect(findings(report, "duplicate_rule").map((f) => [f.file, f.line, f.text])).toEqual([
        [".cursor/rules/style.mdc", 6, "also in AGENTS.md:3: Always run the type checker before you commit;"],
      ]);
    });
  });

  describe("enforceable rules", () => {
    it("turns backticked negative imperatives into valid checks scoped to the repo's sources", async () => {
      const dir = scratch({
        "AGENTS.md": [
          "# Rules",
          "",
          "- Never import `lodash`; use the standard library.",
          "- Do not call `console.log()`; use the logger.",
          "- NEVER use `any` - use `unknown` instead.",
          "- Avoid using `eval()`.",
          "- Don't use `process.exit`.",
          "- Never use `@ts-ignore`.",
        ].join("\n"),
        "src/app.ts": "export const total: number = 1;\n",
      });

      const report = await auditRepo(dir);
      const enforceable = findings(report, "enforceable");

      expect(enforceable.map((f) => [f.line, f.candidate!.id, f.candidate!.rule])).toEqual([
        [3, "no-import-lodash", expect.objectContaining({ type: "ast_forbid_import", modulePattern: "^(?:node:)?lodash(?:/|$)" })],
        [4, "no-console-log", expect.objectContaining({ type: "ast_forbid_call", callee: "console.log" })],
        [5, "no-any", expect.objectContaining({ type: "ast_forbid_node", kind: "AnyKeyword" })],
        [6, "no-eval", expect.objectContaining({ type: "ast_forbid_call", callee: "eval" })],
        [7, "no-process-exit", expect.objectContaining({ type: "regex_forbid" })],
        [8, "no-ts-ignore", expect.objectContaining({ type: "regex_forbid" })],
      ]);
      for (const f of enforceable) {
        expect(DeclarativeCheckSchema.parse(f.candidate)).toEqual(f.candidate);
        expect(f.candidate).toMatchObject({ scope: JS_SCOPE, severity: "warning", sourceRef: `AGENTS.md:${f.line}`, description: f.text });
        expect(f.candidate!.exclude).toContain("**/*.test.*");
        expect(f.candidate!.rule.message).toBe(f.text);
        expect([f.headDebt, f.status]).toEqual([0, "ready"]);
      }
      expect(candidate(report, "no-console-log").text).toBe("Do not call `console.log()`; use the logger.");
    });

    it("skips rules with exceptions, places, subjects, examples, non-callable spans, scoped sections and code", async () => {
      const dir = scratch({
        "AGENTS.md": [
          "# Guide",
          "",
          "- Never call `fetch()` unless the request is cached.",
          "- Don't import `axios` directly.",
          "- Never call `setTimeout()` in hot paths.",
          "- In React components, never call `useState()` conditionally.",
          "- Prefer helpers that never call `Date.now()`.",
          "- Components should never call `fetchUser()`.",
          "- Don't use names such as `find`.",
          "- Never use `npm install --force`.",
          "- Never use `git` to rewrite history.",
          "- Never use `new`.",
          "- Never use any type casts.",
          "- Always use `zod` for parsing.",
          "",
          "## Testing",
          "",
          "- Never import `jest`.",
          "",
          "# Appendix",
          "",
          "- Never import `left-pad`.",
          "",
          "```md",
          "- Never import `moment`.",
          "```",
        ].join("\n"),
        ".cursor/rules/react.mdc": "---\nglobs: src/components/**/*.tsx\n---\n- Never import `jquery`.\n",
        "src/app.ts": "export {};\n",
      });

      const report = await auditRepo(dir);

      expect(findings(report, "enforceable").map((f) => f.candidate!.id)).toEqual(["no-import-left-pad"]);
    });

    it("skips a marker comment, a bare command word, a member of a non-global value and a narrow subsystem, and keeps tests in scope when told", async () => {
      const dir = scratch({
        "AGENTS.md": [
          "# Guide",
          "",
          "- Don't hide imports from bundlers with `webpackIgnore` comments.",
          "- Never import `webpackIgnore` comments.",
          "- **Never use `build`** for these packages.",
          "- Never use `deploy`.",
          "- Do not use raw `theme.hue` values.",
          "- Avoid `as any`, including in tests.",
          "",
          "## TUI Theme Tokens",
          "",
          "- Never call `paint()`.",
          "",
          "## Style Guide",
          "",
          "- Avoid using the `any` type.",
        ].join("\n"),
        "src/app.ts": "export const a = 1;\n",
      });

      const report = await auditRepo(dir);

      expect(findings(report, "enforceable").map((f) => [f.line, f.candidate!.id, f.candidate!.exclude])).toEqual([
        [8, "no-as-any", ["**/dist/**"]],
        [16, "no-any", ["**/*.test.*", "**/*.spec.*", "**/__tests__/**", "**/dist/**"]],
      ]);
    });

    it("skips a ban whose item allows the code with a comment, and keeps the unconditional ban", async () => {
      const dir = scratch({
        "AGENTS.md": [
          "# Guide",
          "",
          "- Avoid `as any`, including in tests, unless accompanied by a comment explaining why",
          "- Avoid `as any`, including in tests. Fix the types, or comment why the cast is needed.",
          "- Avoid `as any`, including in tests.",
        ].join("\n"),
        "src/app.ts": "export const a = 1;\n",
      });

      const report = await auditRepo(dir);

      expect(findings(report, "enforceable").map((f) => [f.line, f.candidate!.id, f.candidate!.exclude])).toEqual([[5, "no-as-any", ["**/dist/**"]]]);
    });

    it("compiles Python rules to regex checks that match the import or call and not lookalikes", async () => {
      const rules = "- Never import `requests`; use `httpx`.\n- Never call `eval()`.\n";
      const clean = scratch({
        "AGENTS.md": rules,
        "app/client.py": "import requests_mock\nfrom requestsx import y\nvalue = ast.literal_eval(text)\n",
        "tests/test_client.py": "import requests\neval('1')\n",
      });
      const dirty = scratch({
        "AGENTS.md": rules,
        "app/client.py": "import os\nfrom requests.adapters import HTTPAdapter\n",
        "app/run.py": "result = eval(expr)\n",
      });

      const cleanReport = await auditRepo(clean);
      const dirtyReport = await auditRepo(dirty);

      for (const id of ["no-import-requests", "no-eval"]) {
        expect(candidate(cleanReport, id).candidate).toMatchObject({ scope: ["**/*.py"], rule: { type: "regex_forbid" } });
        expect(candidate(cleanReport, id).headDebt).toBe(0);
      }
      expect(candidate(dirtyReport, "no-import-requests")).toMatchObject({ headDebt: 1, firstViolation: "app/client.py:2", status: "violated" });
      expect(candidate(dirtyReport, "no-eval")).toMatchObject({ headDebt: 1, firstViolation: "app/run.py:1", status: "violated" });
    });

    it.each([
      ["a git repo", true],
      ["a plain directory", false],
    ])("measures head debt in %s the way dowel check would, skipping tests, build output and non-code mentions", async (_label, git) => {
      const dir = scratch(
        {
          "AGENTS.md": "- Never import `lodash`.\n- Never call `console.log()`.\n",
          "src/a.ts": 'import _ from "lodash";\nexport const a = _.noop;\n',
          "src/b.ts": '// console.log("debug") is only a comment here\nexport const b = "console.log(";\n',
          "src/b.test.ts": 'console.log("tests may log");\n',
          "dist/out.js": 'console.log("built");\n',
        },
        { git },
      );

      const report = await auditRepo(dir);

      expect(candidate(report, "no-import-lodash")).toMatchObject({ headDebt: 1, firstViolation: "src/a.ts:1", status: "violated" });
      expect(candidate(report, "no-console-log")).toMatchObject({ headDebt: 0, status: "ready" });
      expect(candidate(report, "no-console-log").firstViolation).toBeUndefined();
    });
  });

  describe("--write", () => {
    const rules = "- Never import `lodash`.\n- Never call `console.log()`.\n- Never use `any`.\n";
    const existingAny = {
      id: "no-any",
      lessonId: "l-any",
      scope: ["src/**/*.ts"],
      description: "Hand-written any ban",
      rule: { type: "ast_forbid_node" as const, kind: "AnyKeyword", textPattern: "^any$", message: "No any." },
    };

    it("writes only candidates clean at HEAD whose id is new, as checks loadAllChecks reads back and dowel check passes", async () => {
      const dir = scratch({ "AGENTS.md": rules, "src/a.ts": 'import _ from "lodash";\nexport const many = _.noop;\n' });
      const existingPath = writeDeclarativeCheck(dir, DeclarativeCheckSchema.parse(existingAny));
      const existingBefore = fs.readFileSync(existingPath, "utf8");

      const report = await auditRepo(dir, { write: true });

      expect(report.written).toEqual([".context/checks/no-console-log.check.yaml"]);
      expect(report.findings.map((f) => [f.candidate?.id, f.status])).toEqual([
        ["no-import-lodash", "violated"],
        ["no-console-log", "written"],
        ["no-any", "exists"],
      ]);
      expect(fs.readFileSync(existingPath, "utf8")).toBe(existingBefore);
      const loaded = loadAllChecks(dir);
      expect(loaded.find((c) => c.id === "no-console-log")).toEqual(candidate(report, "no-console-log").candidate);
      expect(loaded.find((c) => c.id === "no-console-log")?.severity).toBe("warning");
      expect(loaded.find((c) => c.id === "no-any")).toEqual(DeclarativeCheckSchema.parse(existingAny));

      const check = run(builtCli, ["check", "--repo", dir], dir);
      expect(check.status).toBe(0);
      expect(check.stdout).toContain("PASS: 0 context check violations.");

      const again = await auditRepo(dir, { write: true });
      expect(again.written).toEqual([]);
      expect(candidate(again, "no-console-log").status).toBe("exists");
    });

    it("never overwrites a check file that claims the id, even one that fails to parse", async () => {
      const dir = scratch({ "AGENTS.md": "- Never call `console.log()`.\n", "src/a.ts": "export {};\n" });
      const broken = path.join(dir, ".context", "checks", "no-console-log.check.yaml");
      fs.mkdirSync(path.dirname(broken), { recursive: true });
      fs.writeFileSync(broken, "id: [unterminated\n");

      const report = await auditRepo(dir, { write: true });

      expect(report.written).toEqual([]);
      expect(candidate(report, "no-console-log").status).toBe("exists");
      expect(fs.readFileSync(broken, "utf8")).toBe("id: [unterminated\n");
    });

    it("without typescript, leaves AST candidates unmeasured and unwritten and still writes regex ones", () => {
      // An install whose dist cannot reach a typescript, as in a bundle that keeps typescript external.
      const install = tmpDir("dowel-audit-no-ts-");
      fs.cpSync(path.join(root, "dist"), path.join(install, "dist"), { recursive: true });
      fs.copyFileSync(path.join(root, "package.json"), path.join(install, "package.json"));
      fs.mkdirSync(path.join(install, "node_modules"));
      for (const dep of fs.readdirSync(path.join(root, "node_modules"))) {
        if (dep !== "typescript" && dep !== ".bin") fs.symlinkSync(path.join(root, "node_modules", dep), path.join(install, "node_modules", dep));
      }
      const cli = path.join(install, "dist", "cli", "index.js");
      const dir = scratch({
        "AGENTS.md": "- Never use `any`.\n- Never call `console.log()`.\n- Never use `@ts-ignore`.\n",
        "src/a.ts": "export const total = 1;\n",
        "src/b.ts": "export function log(x: any) { return x; }\n",
      });

      const audit = run(cli, ["audit", "--repo", dir, "--write", "--json"], dir);

      expect(audit.status).toBe(0);
      const report = JSON.parse(audit.stdout) as AuditReport;
      expect(report.findings.map((f) => [f.candidate?.id, f.status, f.headDebt])).toEqual([
        ["no-any", "unmeasured", undefined],
        ["no-console-log", "unmeasured", undefined],
        ["no-ts-ignore", "written", 0],
      ]);
      expect(report.written).toEqual([".context/checks/no-ts-ignore.check.yaml"]);
      expect(run(cli, ["check", "--repo", dir], dir).status).toBe(0);
    });
  });

  describe("dead checks", () => {
    /** A hand-written check file for test code; the schema fills in an omitted `exclude` with its test-file default. */
    const testCheck = (id: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ id, lessonId: "l-tests", scope: ["**/*.test.ts"], description: "Tests use the fixture server", rule: { type: "regex_forbid", pattern: String.raw`\bfetch\(`, message: "Use the fixture server." }, ...extra });
    const testFiles = { "src/a.ts": "export {};\n", "src/a.test.ts": "it('a', () => {});\n", "src/b.test.ts": "it('b', () => {});\n", "dist/c.test.ts": "built\n" };

    it("flags a check whose default exclude removes every file its scope matches, after the instruction-file findings", async () => {
      const dir = scratch({
        "AGENTS.md": "See `src/missing.ts`.\n",
        ...testFiles,
        ".context/checks/tests-default.check.json": testCheck("tests-default"),
        ".context/checks/tests-opt-in.check.json": testCheck("tests-opt-in", { exclude: [] }),
        ".context/checks/e2e-specs.check.json": testCheck("e2e-specs", { scope: ["e2e/**/*.spec.ts"] }),
      });

      const report = await auditRepo(dir);

      expect(report.findings.map((f) => [f.file, f.line, f.kind, f.text])).toEqual([
        ["AGENTS.md", 1, "broken_path", "src/missing.ts"],
        [".context/checks/tests-default.check.json", 1, "dead_check", "tests-default never runs: its exclude list removes all 2 files its scope matches"],
      ]);
    });

    it("reports a dead check without failing, even in a repo with no instruction files", () => {
      const dir = scratch({ ...testFiles, ".context/checks/tests-default.check.json": testCheck("tests-default") });

      const audit = run(builtCli, ["audit", "--repo", dir], dir);

      expect(audit.status).toBe(0);
      expect(audit.stdout.trimEnd().split("\n")).toEqual([
        "No agent instruction files found (AGENTS.md, CLAUDE.md, .cursor/rules/*.mdc, .github/copilot-instructions.md).",
        "",
        "  .context/checks/tests-default.check.json:1  dead check  tests-default never runs: its exclude list removes all 2 files its scope matches",
      ]);
    });
  });

  describe("CLI", () => {
    it("fails on a broken path or a missing script, naming each on its own line", () => {
      const dir = scratch({
        "AGENTS.md": "See `src/missing.ts`.\nRun `npm run lint` before pushing.\n",
        "package.json": JSON.stringify({ scripts: { test: "vitest" } }),
      });

      const audit = run(builtCli, ["audit", "--repo", dir], dir);

      expect(audit.status).toBe(1);
      const tokens = estimateTokens(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"));
      expect(audit.stdout.trimEnd().split("\n")).toEqual([
        `AGENTS.md: ${tokens} tokens/turn, 1 broken path, 1 missing script`,
        "",
        "  AGENTS.md:1  broken path  src/missing.ts",
        "  AGENTS.md:2  missing script  npm run lint",
      ]);
    });

    it("passes with only duplicates and candidates, and --json prints the same report as one JSON document", () => {
      const rule = "- Never import `lodash`, prefer native array methods.\n";
      const dir = scratch({ "AGENTS.md": rule, "CLAUDE.md": rule, "src/a.ts": "export {};\n" });
      const tokens = estimateTokens(rule);

      const text = run(builtCli, ["audit", "--repo", dir], dir);
      const json = run(builtCli, ["audit", "--repo", dir, "--json"], dir);

      expect(text.status).toBe(0);
      expect(text.stdout.trimEnd().split("\n")).toEqual([
        `AGENTS.md: ${tokens} tokens/turn, 1 enforceable rule (1 ready to write)`,
        `CLAUDE.md: ${tokens} tokens/turn, 1 duplicate rule`,
        `Total: ${tokens * 2} tokens/turn across 2 files, 1 duplicate rule, 1 enforceable rule (1 ready to write)`,
        "",
        "  AGENTS.md:1  enforceable  no-import-lodash [ast_forbid_import] ready to write: Never import `lodash`, prefer native array methods.",
        "  CLAUDE.md:1  duplicate rule  also in AGENTS.md:1: Never import `lodash`, prefer native array methods.",
      ]);
      expect(json.status).toBe(0);
      const report = JSON.parse(json.stdout) as AuditReport;
      expect(report.files.map((f) => f.file)).toEqual(["AGENTS.md", "CLAUDE.md"]);
      expect(report.findings.map((f) => [f.file, f.kind])).toEqual([
        ["AGENTS.md", "enforceable"],
        ["CLAUDE.md", "duplicate_rule"],
      ]);
      expect(fs.existsSync(path.join(dir, ".context", "checks"))).toBe(false);
    });
  });
});
