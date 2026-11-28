import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileHotBlackboard } from "../src/core/store.js";
import { handleClaudeHook } from "../src/runtime/hooks.js";

describe("swarm blackboard: notes reach the other agents once", () => {
  let dir: string;
  const saved = { ...process.env };
  const note = (author: string, fact: string, expiresAt = new Date(Date.now() + 60_000).toISOString()) =>
    new FileHotBlackboard(path.join(dir, "bb.jsonl")).publish({ swarmRun: "t", author, paths: [], kind: "interface_change", fact, expiresAt });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-bb-"));
    process.env.CTX_HOME = path.join(dir, "home");
    process.env.CLAUDE_PROJECT_DIR = dir;
    process.env.CTX_BLACKBOARD = path.join(dir, "bb.jsonl");
    process.env.CTX_AGENT = "pricer";
  });
  afterEach(() => {
    process.env = { ...saved };
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("skips own, expired and invalidated notes and advances the cursor", async () => {
    const bb = new FileHotBlackboard(path.join(dir, "bb.jsonl"), "pricer");
    await note("pricer", "mine");
    await note("parser", "stale", new Date(Date.now() - 1).toISOString());
    const dead = await note("parser", "withdrawn");
    await bb.invalidate(dead.id, "parser", "wrong");
    const live = await note("parser", "records carry priceCents");

    const first = await bb.pullSince([]);
    expect(first.notes.map((n) => n.fact)).toEqual(["records carry priceCents"]);
    expect(live.seq).toBe(first.cursor);
    expect((await bb.pullSince([], first.cursor)).notes).toEqual([]);
  });

  it("delivers a note on the next tool call, then holds the stop once for a late one", async () => {
    const call = { session_id: "s1", cwd: dir, tool_name: "Bash", tool_input: { command: "npm test" } };
    expect((await handleClaudeHook("pre-tool", call)).stdout).toBeUndefined();

    await note("parser", "records carry priceCents");
    expect((await handleClaudeHook("pre-tool", call)).stdout).toContain("[swarm-hot:interface_change by parser] records carry priceCents");
    expect((await handleClaudeHook("pre-tool", call)).stdout).toBeUndefined();

    await note("reporter", "summary totals are cents");
    const stop = await handleClaudeHook("stop", { session_id: "s1", cwd: dir });
    expect(stop.exitCode).toBe(2);
    expect(stop.stderr).toContain("summary totals are cents");
    expect((await handleClaudeHook("stop", { session_id: "s1", cwd: dir })).exitCode).toBe(0);
  });
});
