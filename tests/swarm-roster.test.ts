import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { joinRoster, ownerOf, parseTypecheckErrors, readRoster, routeSeamErrors, SwarmRoster } from "../src/core/seam.js";
import { requireTypeScript } from "../src/core/typescript.js";
import { joinWorktreeSwarm } from "../src/core/worktree-swarm.js";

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

// Loads dowel, reports ready, then joins one swarm per trial at a shared instant, so all lanes write at once.
const JOINER = `
import path from "node:path";
const [mod, base, lane, trials, gapMs] = process.argv.slice(2);
const { joinWorktreeSwarm } = await import(mod);
process.stdout.write("ready\\n");
const startAt = await new Promise((resolve) => process.stdin.once("data", (d) => resolve(Number(String(d).trim()))));
for (let t = 0; t < Number(trials); t++) {
  const at = startAt + t * Number(gapMs);
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, at - Date.now() - 3)));
  while (Date.now() < at);
  joinWorktreeSwarm({
    repoRoot: path.join(base, "lanes", "lane" + lane + "-t" + t),
    swarmId: "race-" + t,
    agent: "lane" + lane,
    owns: ["src/l" + lane + "/"],
    sharedStateDir: path.join(base, "shared"),
  });
}
`;

describe("swarm roster under concurrent joins", () => {
  it("keeps all 8 agents when 8 processes join the same swarm at once, in 20 of 20 trials", async () => {
    const base = tmpDir("ctx-roster-race-");
    const script = path.join(base, "joiner.mjs");
    fs.writeFileSync(script, JOINER);
    const mod = pathToFileURL(path.join(repo, "src", "core", "worktree-swarm.ts")).href;
    const lanes = 8;
    const trials = 20;

    const children = Array.from({ length: lanes }, (_, lane) =>
      spawn(process.execPath, ["--import", "tsx", script, mod, base, String(lane), String(trials), "50"], {
        cwd: repo,
        stdio: ["pipe", "pipe", "inherit"],
      }),
    );
    const exits = children.map((c) => new Promise<number | null>((resolve) => c.once("exit", resolve)));
    await Promise.all(
      children.map((c, i) =>
        Promise.race([
          new Promise<void>((resolve) => c.stdout.once("data", () => resolve())),
          exits[i].then((code) => Promise.reject(new Error(`joiner ${i} exited ${code} before it was ready`))),
        ]),
      ),
    );
    const startAt = Date.now() + 200;
    for (const c of children) c.stdin.end(`${startAt}\n`);
    expect(await Promise.all(exits)).toEqual(Array(lanes).fill(0));

    const everyLane: SwarmRoster = {
      agents: Object.fromEntries(Array.from({ length: lanes }, (_, n) => [`lane${n}`, { owns: [`src/l${n}/`] }])),
    };
    const rosterPaths = Array.from({ length: trials }, (_, t) => path.join(base, "shared", `race-${t}`, "roster.json"));
    const rosters = rosterPaths.map(readRoster);
    expect(rosters.reduce((n, r) => n + Object.keys(r.agents).length, 0)).toBe(lanes * trials);
    expect(rosters).toEqual(Array(trials).fill(everyLane));
  });

  it("reads a hand-written roster.json together with joined agents, an agent's own join wins, and the file stays as written", () => {
    const base = tmpDir("ctx-roster-union-");
    const shared = path.join(base, "shared");
    const rosterPath = path.join(shared, "s", "roster.json");
    fs.mkdirSync(path.dirname(rosterPath), { recursive: true });
    const handWritten = JSON.stringify({ agents: { core: { owns: ["old/"] }, api: { owns: ["src/api/"] } } });
    fs.writeFileSync(rosterPath, handWritten);

    const binding = joinWorktreeSwarm({ repoRoot: path.join(base, "core"), swarmId: "s", agent: "core", owns: ["src/core/"], sharedStateDir: shared });

    expect(binding.rosterPath).toBe(rosterPath);
    expect(readRoster(rosterPath)).toEqual({ agents: { core: { owns: ["src/core/"] }, api: { owns: ["src/api/"] } } });
    expect(fs.readFileSync(rosterPath, "utf8")).toBe(handWritten);
  });

  it("keeps an agent named __proto__ or constructor as an ordinary agent, from a legacy roster.json or a join", () => {
    const base = tmpDir("ctx-roster-proto-");
    const legacyPath = path.join(base, "legacy", "roster.json");
    fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
    fs.writeFileSync(legacyPath, '{"agents":{"__proto__":{"owns":["known/"]},"api":{"owns":["src/api/"]}}}');

    const legacy = readRoster(legacyPath);
    expect(Object.keys(legacy.agents).sort()).toEqual(["__proto__", "api"]);
    expect(ownerOf(legacy, "known/file.ts")).toBe("__proto__");

    const joinedPath = path.join(base, "joined", "roster.json");
    for (const [i, agent] of ["__proto__", "constructor", "api"].entries()) joinRoster(joinedPath, agent, [`dir${i}/`]);

    const joined = readRoster(joinedPath);
    expect(Object.keys(joined.agents).sort()).toEqual(["__proto__", "api", "constructor"]);
    expect(ownerOf(joined, "dir0/a.ts")).toBe("__proto__");
    expect(ownerOf(joined, "dir1/a.ts")).toBe("constructor");
    expect(ownerOf(readRoster(path.join(base, "none", "roster.json")), "x.ts")).toBeNull();
    expect(readRoster(path.join(base, "none", "roster.json")).agents.constructor).toBeUndefined();
    expect(({} as Record<string, unknown>).owns).toBeUndefined();
  });

  it("drops an agent as soon as its roster.d entry is deleted, though roster.json still lists it", () => {
    const base = tmpDir("ctx-roster-leave-");
    const rosterPath = path.join(base, "s", "roster.json");
    joinRoster(rosterPath, "api", ["src/api/"]);
    joinRoster(rosterPath, "ui", ["web/"]);
    const entryDir = path.join(base, "s", "roster.d");
    const uiEntry = fs.readdirSync(entryDir).find((f) => JSON.parse(fs.readFileSync(path.join(entryDir, f), "utf8")).agent === "ui")!;

    fs.rmSync(path.join(entryDir, uiEntry));

    expect(Object.keys(JSON.parse(fs.readFileSync(rosterPath, "utf8")).agents).sort()).toEqual(["api", "ui"]);
    expect(readRoster(rosterPath)).toEqual({ agents: { api: { owns: ["src/api/"] } } });
  });

  it("gives every distinct agent name its own entry inside roster.d and keeps the exact name", () => {
    const base = tmpDir("ctx-roster-names-");
    const shared = path.join(base, "shared");
    const names = ["api", "API", "a/b", "a_b", "../escape", "..", "ui team"];
    const rosterPaths = names.map(
      (agent, i) => joinWorktreeSwarm({ repoRoot: path.join(base, `ws${i}`), swarmId: "s", agent, owns: [`own${i}/`], sharedStateDir: shared }).rosterPath,
    );
    const swarmDir = path.dirname(rosterPaths[0]);
    const entryDir = path.join(swarmDir, "roster.d");

    const entries = fs.readdirSync(entryDir).map((f) => JSON.parse(fs.readFileSync(path.join(entryDir, f), "utf8")));
    expect(entries.map((e) => [e.agent, e.owns]).sort()).toEqual(names.map((agent, i) => [agent, [`own${i}/`]]).sort());
    expect(fs.readdirSync(swarmDir).sort()).toEqual(["blackboard.jsonl", "roster.d", "roster.json"]);
    expect(fs.readdirSync(shared)).toEqual(["s"]);
  });
});

describe("ownerOf matches whole path segments", () => {
  it("owns a path and what sits under it, never a sibling that only shares its spelling", () => {
    const roster: SwarmRoster = { agents: { api: { owns: ["src/api"] }, barrel: { owns: ["src/index.ts"] }, web: { owns: ["./web/"] } } };

    expect(ownerOf(roster, "src/api/routes.ts")).toBe("api");
    expect(ownerOf(roster, "src/api")).toBe("api");
    expect(ownerOf(roster, "./src/api/routes.ts")).toBe("api");
    expect(ownerOf(roster, "src/api-client.ts")).toBeNull();
    expect(ownerOf(roster, "src/apiary/hive.ts")).toBeNull();
    expect(ownerOf(roster, "src/index.ts")).toBe("barrel");
    expect(ownerOf(roster, "src/index.tsx")).toBeNull();
    expect(ownerOf(roster, "web/app.tsx")).toBe("web");
    expect(ownerOf(roster, "web")).toBe("web");
    expect(ownerOf(roster, "webapp/app.tsx")).toBeNull();
    expect(ownerOf({ agents: { solo: { owns: ["."] } } }, "src/any.ts")).toBe("solo");
  });

  it("routes an error in src/api-client.ts to its owner, not to the agent that owns src/api", () => {
    const roster: SwarmRoster = { agents: { api: { owns: ["src/api"] }, client: { owns: ["src/api-client.ts"] } } };
    const errors = parseTypecheckErrors("src/api-client.ts(3,1): error TS2305: Module './api/routes.js' has no exported member 'list'.");
    const readFile = (): string | null => null;

    expect(routeSeamErrors(errors, roster, "api", readFile)).toEqual([]);
    expect(routeSeamErrors(errors, roster, "client", readFile).map((e) => e.file)).toEqual(["src/api-client.ts"]);
  });
});

describe("swarm join keeps its binding file out of git status", () => {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.excludesFile=/dev/null", ...args], { cwd, encoding: "utf8" });

  it("ignores .context/swarm.active.json with one info/exclude line across rejoins, worktrees and sub-folders", () => {
    const base = tmpDir("ctx-exclude-");
    const main = path.join(base, "repo");
    const peer = path.join(base, "peer");
    fs.mkdirSync(path.join(main, "packages", "api"), { recursive: true });
    git(base, "init", "-q", "-b", "main", main);
    fs.writeFileSync(path.join(main, "README.md"), "# r\n");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "init");
    git(main, "worktree", "add", "-q", "-b", "peer", peer);
    fs.writeFileSync(path.join(main, "notes.txt"), "untracked\n");

    joinWorktreeSwarm({ repoRoot: main, swarmId: "s", agent: "data", owns: ["src/types/"] });
    joinWorktreeSwarm({ repoRoot: main, swarmId: "s", agent: "data", owns: ["src/types/"] });
    joinWorktreeSwarm({ repoRoot: peer, swarmId: "s", agent: "api", owns: ["src/api/"] });
    joinWorktreeSwarm({ repoRoot: path.join(main, "packages", "api"), swarmId: "s", agent: "pkg", owns: ["packages/api/"] });

    expect(fs.existsSync(path.join(main, ".context", "swarm.active.json"))).toBe(true);
    expect(fs.existsSync(path.join(main, "packages", "api", ".context", "swarm.active.json"))).toBe(true);
    expect(git(main, "status", "--porcelain", "--untracked-files=all")).toBe("?? notes.txt\n");
    expect(git(peer, "status", "--porcelain", "--untracked-files=all")).toBe("");
    const exclude = fs.readFileSync(path.join(main, ".git", "info", "exclude"), "utf8").split("\n");
    expect(exclude.filter((line) => line.includes("swarm.active.json"))).toEqual(["**/.context/swarm.active.json"]);
  });

  it("keeps the binding out of git status in a folder whose name reads as a glob, like app/[id]", () => {
    const base = tmpDir("ctx-exclude-glob-");
    const main = path.join(base, "repo");
    const peer = path.join(base, "peer");
    git(base, "init", "-q", "-b", "main", main);
    git(main, "commit", "-q", "--allow-empty", "-m", "init");
    git(main, "worktree", "add", "-q", "-b", "peer", peer);

    for (const dir of [path.join(peer, "app", "[id]"), path.join(main, "app", "(group)", "*star")]) {
      fs.mkdirSync(dir, { recursive: true });
      joinWorktreeSwarm({ repoRoot: dir, swarmId: "s", agent: "api", owns: ["src/"] });
      joinWorktreeSwarm({ repoRoot: dir, swarmId: "s", agent: "api", owns: ["src/"] });
      expect(fs.existsSync(path.join(dir, ".context", "swarm.active.json"))).toBe(true);
    }

    expect(git(peer, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(git(main, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });
});

describe("requireTypeScript", () => {
  const fakeProject = (version: string): string => {
    const dir = tmpDir("ctx-ts-project-");
    const pkg = path.join(dir, "node_modules", "typescript");
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "typescript", version, main: "index.js" }));
    fs.writeFileSync(path.join(pkg, "index.js"), `module.exports = { version: ${JSON.stringify(version)} };\n`);
    fs.mkdirSync(path.join(dir, "src", "deep"), { recursive: true });
    return dir;
  };

  it("prefers the project's own typescript, from any folder inside it, and loads it once", () => {
    const project = fakeProject("0.0.0-project");
    const first = requireTypeScript(project);

    expect(first.version).toBe("0.0.0-project");
    expect(requireTypeScript(path.join(project, "src", "deep"))).toBe(first);
  });

  it("falls back to the typescript dowel was installed with when the project has none", () => {
    expect(requireTypeScript(tmpDir("ctx-ts-bare-"))).toBe(createRequire(import.meta.url)("typescript"));
  });

  it("works with no typescript beside dowel, and names the folder in a one-line error when neither has it", () => {
    // A copy outside this repo cannot reach dowel's node_modules; it runs standalone because the module imports only node builtins.
    const isolated = tmpDir("ctx-ts-isolated-");
    const source = fs.readFileSync(path.join(repo, "src", "core", "typescript.ts"), "utf8");
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
    fs.writeFileSync(path.join(isolated, "typescript.mjs"), js);
    const project = fakeProject("0.0.0-project");
    const bare = tmpDir("ctx-ts-bare-");
    fs.writeFileSync(
      path.join(isolated, "probe.mjs"),
      [
        `import { requireTypeScript } from "./typescript.mjs";`,
        `const out = { project: requireTypeScript(${JSON.stringify(project)}).version };`,
        `try { requireTypeScript(${JSON.stringify(bare)}); } catch (e) { out.error = e.message; }`,
        `console.log(JSON.stringify(out));`,
      ].join("\n"),
    );

    const out = JSON.parse(execFileSync(process.execPath, [path.join(isolated, "probe.mjs")], { encoding: "utf8", env: { ...process.env, NODE_PATH: "" } }));

    expect(out.project).toBe("0.0.0-project");
    expect(out.error).toContain(bare);
    expect(out.error).not.toContain("\n");
  });
});
