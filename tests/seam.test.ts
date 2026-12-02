import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SwarmRoster, formatSeamRepair, parseTypecheckErrors, publishSnapshot, routeSeamErrors, seamRepairRound } from "../src/core/seam.js";
import { handleClaudeHook } from "../src/runtime/hooks.js";

const roster: SwarmRoster = {
  agents: { core: { owns: ["source/core/"] }, api: { owns: ["source/types/", "source/index.ts"] } },
};

describe("seam errors: parsing and routing", () => {
  const output = [
    "source/core/Ky.ts(199,4): error TS2322: Type '() => Promise<unknown>' is not assignable to type 'JsonFn'.",
    "  Type 'Promise<unknown>' is not assignable to type 'Promise<string>'.",
    "  source/types/ResponsePromise.ts(4,2): The expected type comes from property 'json' which is declared here.",
    "source/index.ts:7:10 - error TS2305: Module '\"./core/Ky.js\"' has no exported member 'Kyy'.",
    "",
    "Found 2 errors.",
  ].join("\n");
  const files: Record<string, string> = {
    "source/types/ResponsePromise.ts": ["// types", "export type ResponsePromise = {", "  text: () => Promise<string>;", "  json: JsonFn;", "};", "// end"].join("\n"),
    "source/core/Ky.ts": ["import x from 'x';", "export class Ky {}", "const hidden = 1;", "export const create = () => new Ky();"].join("\n"),
  };
  const readFile = (file: string): string | null => files[file] ?? null;

  it("reads both tsc formats and keeps the follow-up lines with their error", () => {
    const errors = parseTypecheckErrors(output);
    expect(errors.map((e) => [e.file, e.line, e.code])).toEqual([
      ["source/core/Ky.ts", 199, "TS2322"],
      ["source/index.ts", 7, "TS2305"],
    ]);
    expect(errors[0].detail).toHaveLength(2);
    expect(errors[1].detail).toEqual([]);
  });

  it("makes paths under the checked tree relative", () => {
    expect(parseTypecheckErrors("/tmp/shadow/source/a.ts(1,1): error TS1: x", "/tmp/shadow")[0].file).toBe("source/a.ts");
  });

  it("gives an agent only the errors in its own files, with the other agent's lines the error points at", () => {
    const core = routeSeamErrors(parseTypecheckErrors(output), roster, "core", readFile);
    expect(core.map((e) => e.file)).toEqual(["source/core/Ky.ts"]);
    expect(core[0].snippets).toEqual([
      {
        file: "source/types/ResponsePromise.ts",
        owner: "api",
        lines: [2, 3, 4, 5, 6].map((n) => ({ n, text: files["source/types/ResponsePromise.ts"].split("\n")[n - 1] })),
      },
    ]);
  });

  it("shows what a module exports when the error is a missing export", () => {
    const api = routeSeamErrors(parseTypecheckErrors(output), roster, "api", readFile);
    expect(api.map((e) => e.file)).toEqual(["source/index.ts"]);
    expect(api[0].snippets[0]).toMatchObject({ file: "source/core/Ky.ts", owner: "core" });
    expect(api[0].snippets[0].lines.map((l) => l.n)).toEqual([2, 4]);
    const message = formatSeamRepair(api);
    expect(message).toContain("source/index.ts(7): error TS2305");
    expect(message).toContain("source/core/Ky.ts (owned by the core agent) currently reads:");
    expect(message).toContain("4 | export const create = () => new Ky();");
  });

  it("shows how the other agent now declares a type when a property on it is missing", () => {
    const renameRoster: SwarmRoster = { agents: { data: { owns: ["src/types/"] }, api: { owns: ["src/api/"] } } };
    const renameFiles: Record<string, string> = {
      "src/types/order.ts": "export interface Order {\n  id: string;\n  amountCents: number;\n}\n",
      "src/api/refund.ts": 'import type { Order } from "../types/order";\n\nexport function refundTotal(order: Order) {\n  return order.amount;\n}\n',
    };
    const tsc = "src/api/refund.ts(4,16): error TS2339: Property 'amount' does not exist on type 'Order'.";
    const routed = routeSeamErrors(parseTypecheckErrors(tsc), renameRoster, "api", (f) => renameFiles[f] ?? null);
    expect(routed[0].snippets).toEqual([
      { file: "src/types/order.ts", owner: "data", lines: [1, 2, 3, 4].map((n) => ({ n, text: renameFiles["src/types/order.ts"].split("\n")[n - 1] })) },
    ]);
    expect(formatSeamRepair(routed)).toContain(
      "  src/types/order.ts (owned by the data agent) currently reads:\n    1 | export interface Order {\n    2 |   id: string;\n    3 |   amountCents: number;\n    4 | }",
    );
  });

  it("routes nothing to an agent whose files compile", () => {
    const errors = parseTypecheckErrors("source/core/Ky.ts(1,1): error TS1: x");
    expect(routeSeamErrors(errors, roster, "api", readFile)).toEqual([]);
  });
});

describe("seam repair round on a shadow merge", () => {
  let dir: string;
  const saved = { ...process.env };
  const checkout = (name: string, files: Record<string, string>): string => {
    const ws = path.join(dir, name);
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true });
      fs.writeFileSync(path.join(ws, rel), content);
    }
    return ws;
  };
  // stands in for tsc: the merged tree compiles only if core calls the name the api agent really exported
  const command =
    `grep -q "wanted" source/types/api.ts && grep -q "wanted" source/core/use.ts || ` +
    `{ echo "source/core/use.ts(1,10): error TS2305: Module '\\"../types/api.js\\"' has no exported member 'guessed'."; exit 1; }`;
  let coreWs: string;
  let apiWs: string;
  let rosterPath: string;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-seam-test-")));
    const base = { "source/types/api.ts": "export const old = 1;\n", "source/core/use.ts": "import { old } from '../types/api.js';\n" };
    coreWs = checkout("core", { ...base, "source/core/use.ts": "import { guessed } from '../types/api.js';\n" });
    apiWs = checkout("api", { ...base, "source/types/api.ts": "export const wanted = 1;\n" });
    rosterPath = path.join(dir, "run", "roster.json");
    fs.mkdirSync(path.dirname(rosterPath), { recursive: true });
    fs.writeFileSync(rosterPath, JSON.stringify(roster));
  });
  afterEach(() => {
    process.env = { ...saved };
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("checks the other agent's published files, not this checkout's stale copy, and runs once", async () => {
    publishSnapshot(apiWs, path.join(dir, "run", "seam"), "api", roster.agents.api.owns);
    const first = await seamRepairRound({ ws: coreWs, rosterPath, agent: "core", command, waitSeconds: 5 });
    expect(first.checked).toBe(true);
    expect(first.errors.map((e) => e.file)).toEqual(["source/core/use.ts"]);
    expect(first.errors[0].snippets[0].lines).toEqual([{ n: 1, text: "export const wanted = 1;" }]);
    expect(fs.readFileSync(path.join(coreWs, "source/types/api.ts"), "utf8")).toContain("old"); // the checkout is untouched

    expect(await seamRepairRound({ ws: coreWs, rosterPath, agent: "core", command, waitSeconds: 5 })).toEqual({ checked: false, errors: [] });
    // the api agent's own files compile: it waits for core's snapshot (already published) and stops clean
    expect(await seamRepairRound({ ws: apiWs, rosterPath, agent: "api", command, waitSeconds: 5 })).toEqual({ checked: true, errors: [] });
  });

  it("lets the agent stop without a check when the others never finish", async () => {
    expect(await seamRepairRound({ ws: coreWs, rosterPath, agent: "core", command, waitSeconds: 1 })).toEqual({ checked: false, errors: [] });
  });

  it("holds the Stop hook for one repair round, then lets the agent finish", async () => {
    publishSnapshot(apiWs, path.join(dir, "run", "seam"), "api", roster.agents.api.owns);
    fs.mkdirSync(path.join(coreWs, ".context"));
    fs.writeFileSync(path.join(coreWs, ".context", "config.yaml"), `repo: demo\nswarm:\n  seam_check_command: ${JSON.stringify(command)}\n  seam_wait_seconds: 5\n`);
    Object.assign(process.env, { CTX_HOME: path.join(dir, "home"), CLAUDE_PROJECT_DIR: coreWs, CTX_SWARM_ROSTER: rosterPath, CTX_AGENT: "core" });

    const held = await handleClaudeHook("stop", { session_id: "s1", cwd: coreWs, stop_hook_active: true });
    expect(held.exitCode).toBe(2);
    expect(held.stderr).toContain("has no exported member 'guessed'");
    expect(held.stderr).toContain("1 | export const wanted = 1;");
    expect(held.injected).toMatchObject({ seamChecked: true, seamErrors: 1 });
    expect((await handleClaudeHook("stop", { session_id: "s1", cwd: coreWs, stop_hook_active: true })).exitCode).toBe(0);
  });
});

describe("Python seam diagnostics: tracebacks, mypy/pyright, and peer module export snippets", () => {
  const pyRoster: SwarmRoster = {
    agents: {
      inference: { owns: ["src/warrantgen/infer.py"] },
      cli: { owns: ["src/warrantgen/cli.py", "src/warrantgen/__init__.py"] },
    },
  };
  const pyFiles: Record<string, string> = {
    "src/warrantgen/infer.py": [
      "from dataclasses import dataclass",
      "class Rule:",
      "    pass",
      "def load_trace(path):",
      "    return []",
      "def infer(records):",
      "    return {}, {}",
    ].join("\n"),
    "src/warrantgen/cli.py": "from warrantgen.infer import infer_rules\n",
  };
  const readFile = (f: string): string | null => pyFiles[f] ?? null;

  it("parses Python ImportError tracebacks, routes to the caller owner, and attaches peer module exports", () => {
    const traceback = [
      "Traceback (most recent call last):",
      '  File "<string>", line 1, in <module>',
      '  File "/tmp/shadow/src/warrantgen/cli.py", line 1, in <module>',
      "    from warrantgen.infer import infer_rules",
      "ImportError: cannot import name 'infer_rules' from 'warrantgen.infer' (/tmp/shadow/src/warrantgen/infer.py)",
    ].join("\n");

    const parsed = parseTypecheckErrors(traceback, "/tmp/shadow");
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      file: "src/warrantgen/cli.py",
      line: 1,
      code: "ImportError",
    });

    const cliErrors = routeSeamErrors(parsed, pyRoster, "cli", readFile);
    expect(cliErrors).toHaveLength(1);
    expect(cliErrors[0].snippets[0]).toMatchObject({
      file: "src/warrantgen/infer.py",
      owner: "inference",
    });
    expect(cliErrors[0].snippets[0].lines.map((l) => l.text)).toEqual([
      "class Rule:",
      "def load_trace(path):",
      "def infer(records):",
    ]);
    expect(routeSeamErrors(parsed, pyRoster, "inference", readFile)).toEqual([]);
  });

  it("parses mypy and pyright Python diagnostics cleanly", () => {
    const out = [
      "src/warrantgen/cli.py:12: error: Argument 1 to 'infer' has incompatible type 'str' [arg-type]",
      "  /tmp/shadow/src/warrantgen/infer.py:6:5 - error: Return type mismatch",
    ].join("\n");
    const parsed = parseTypecheckErrors(out, "/tmp/shadow");
    expect(parsed.map((e) => [e.file, e.line, e.code])).toEqual([
      ["src/warrantgen/cli.py", 12, "PY_ERROR"],
      ["src/warrantgen/infer.py", 6, "PY_ERROR"],
    ]);
  });

  it("parses custom & stdlib Python exceptions and avoids false-blaming innocent peers on extraCommands", async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-py-seam-")));
    try {
      const inferWs = path.join(tmp, "infer");
      const cliWs = path.join(tmp, "cli");
      for (const ws of [inferWs, cliWs]) {
        fs.mkdirSync(path.join(ws, "src/warrantgen"), { recursive: true });
        fs.writeFileSync(path.join(ws, "src/warrantgen/infer.py"), "def infer():\n    raise FileNotFoundError('missing')\n");
        fs.writeFileSync(path.join(ws, "src/warrantgen/cli.py"), "from warrantgen.infer import infer\n");
      }
      const rosterPath = path.join(tmp, "run", "roster.json");
      fs.mkdirSync(path.dirname(rosterPath), { recursive: true });
      fs.writeFileSync(rosterPath, JSON.stringify(pyRoster));
      publishSnapshot(inferWs, path.join(tmp, "run", "seam"), "inference", pyRoster.agents.inference.owns);
      publishSnapshot(cliWs, path.join(tmp, "run", "seam"), "cli", pyRoster.agents.cli.owns);

      const extraCmd =
        `python3 -c "import sys; sys.path.insert(0, 'src'); from warrantgen.infer import infer; infer()"`;
      // cli agent is innocent (error is inside inference's infer.py) -> must get 0 errors!
      const cliRes = await seamRepairRound({
        ws: cliWs,
        rosterPath,
        agent: "cli",
        command: "true",
        extraCommands: [extraCmd],
        waitSeconds: 5,
      });
      expect(cliRes).toEqual({ checked: true, errors: [] });

      // inference agent owns infer.py -> must receive the FileNotFoundError routed directly to it!
      const infRes = await seamRepairRound({
        ws: inferWs,
        rosterPath,
        agent: "inference",
        command: "true",
        extraCommands: [extraCmd],
        waitSeconds: 5,
      });
      expect(infRes.checked).toBe(true);
      expect(infRes.errors).toHaveLength(1);
      expect(infRes.errors[0]).toMatchObject({
        file: "src/warrantgen/infer.py",
        line: 2,
        code: "FileNotFoundError",
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("resolves monorepo sub-package tsc paths back to roster-prefixed owners", () => {
    const monoRoster: SwarmRoster = {
      agents: {
        lib: { owns: ["web/lib/"] },
        app: { owns: ["web/app/"] },
      },
    };
    const monoFiles: Record<string, string> = {
      "web/app/sitemap.ts": "import { buildSitemap } from '../lib/seo';\n",
      "web/lib/seo.ts": "export function sitemapEntries() { return []; }\n",
    };
    const errors = parseTypecheckErrors("app/sitemap.ts(1,10): error TS2305: Module '\"../lib/seo\"' has no exported member 'buildSitemap'.");
    const routed = routeSeamErrors(errors, monoRoster, "app", (f) => monoFiles[f] ?? null);
    expect(routed).toHaveLength(1);
    expect(routed[0].file).toBe("web/app/sitemap.ts");
    expect(routed[0].snippets[0]).toMatchObject({ file: "web/lib/seo.ts", owner: "lib" });
  });
});
