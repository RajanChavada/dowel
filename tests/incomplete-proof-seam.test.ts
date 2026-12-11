import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SwarmRoster, formatSeamRepair, publishSnapshot, seamRepairRound } from "../src/core/seam.js";

const roster: SwarmRoster = { agents: { a: { owns: ["src/a.ts"] }, b: { owns: ["src/b.ts"] } } };

describe("a seam round that cannot prove the merge says so", () => {
  let dir: string;
  let rosterPath: string;
  let skips: string[];
  const ws = (agent: string): string => path.join(dir, agent);
  const round = (opts: { command: string; extraCommands?: string[]; waitSeconds?: number }) =>
    seamRepairRound({ ws: ws("a"), rosterPath, agent: "a", waitSeconds: 5, onSkip: (reason) => skips.push(reason), ...opts });
  const peerPublishes = (): void => publishSnapshot(ws("b"), path.join(dir, "run", "seam"), "b", roster.agents.b.owns);

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-seam-proof-")));
    for (const agent of ["a", "b"]) {
      fs.mkdirSync(path.join(ws(agent), "src"), { recursive: true });
      fs.writeFileSync(path.join(ws(agent), "src", `${agent}.ts`), `export const ${agent} = 1;\n`);
    }
    rosterPath = path.join(dir, "run", "roster.json");
    fs.mkdirSync(path.dirname(rosterPath), { recursive: true });
    fs.writeFileSync(rosterPath, JSON.stringify(roster));
    skips = [];
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("reports a missing typecheck binary (exit 127) as a failed check, with the command and its output", async () => {
    peerPublishes();
    const res = await round({ command: "dowel-no-such-tsc --noEmit" });

    expect(res.checked).toBe(true);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toMatchObject({ file: "src/a.ts", code: "CTX_SEAM_CHECK_FAIL" });
    expect(res.errors[0].message).toContain("`dowel-no-such-tsc --noEmit`");
    expect(res.errors[0].message).toContain("exit 127");
    expect(res.errors[0].detail.join("\n")).toMatch(/dowel-no-such-tsc.*not found/);
    expect(skips).toEqual([]);
  });

  it.each([
    { name: "the typecheck", command: "false" },
    { name: "an extra command", command: "true", extraCommands: ["false"] },
  ])("reports $name exiting 1 with no output as a failed check", async ({ command, extraCommands }) => {
    peerPublishes();
    const res = await round({ command, extraCommands });

    expect(res.checked).toBe(true);
    expect(res.errors.map((e) => [e.file, e.code])).toEqual([["src/a.ts", "CTX_SEAM_CHECK_FAIL"]]);
    expect(res.errors[0].message).toContain("`false`");
    expect(res.errors[0].message).toContain("exit 1");
  });

  it("tells onSkip which peer never published and how long it waited, and still returns an unchecked round", async () => {
    expect(await round({ command: "true", waitSeconds: 1 })).toEqual({ checked: false, errors: [] });
    expect(skips).toEqual(["b did not publish within 1 s"]);
  });

  it("words the repair message as an unproven merge, showing the last 6 output lines, not as a compile error", async () => {
    peerPublishes();
    const noisy = `for i in 1 2 3 4 5 6 7; do echo progress $i; done; printf 'sh: %s: command not found\\n' tsc >&2; exit 127`;
    const message = formatSeamRepair((await round({ command: noisy })).errors);

    expect(message).not.toContain("does not compile");
    expect(message).not.toContain("typechecked");
    expect(message).toContain("not proven");
    expect(message).toContain("tsc: command not found");
    expect(message).toContain("progress 3");
    expect(message).not.toContain("progress 2");
  });
});
