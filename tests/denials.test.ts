import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getLocalHomeDir } from "../src/core/config.js";
import { DenialLedger, denialLedgerPath, detectShellWrite } from "../src/core/denials.js";

const at = (s: number): string => `2026-01-01T00:00:0${s}.000Z`;

describe("denial ledger: attempts count per rule+path until resolved", () => {
  let dir: string;
  let ledger: DenialLedger;
  const saved = { ...process.env };
  const deny = (ruleId: string, filePath: string, s: number) => ledger.recordDenial({ at: at(s), source: "check", ruleId, path: filePath });

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-denials-")));
    ledger = new DenialLedger(path.join(dir, "nested", "denials.jsonl"));
    process.env.CTX_HOME = path.join(dir, "home");
    delete process.env.CTX_BLACKBOARD;
  });
  afterEach(() => {
    process.env = { ...saved };
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips records and skips blank, torn and foreign lines", () => {
    expect(ledger.read()).toEqual([]);
    const denied = { kind: "denied", at: at(1), source: "check", ruleId: "r1", path: "a.ts", attempt: 1 } as const;
    const resolved = { kind: "resolved", at: at(2), source: "stop-check", ruleId: "r1", path: "a.ts" } as const;
    ledger.append(denied);
    fs.appendFileSync(ledger.file, '{"kind":"denied","at":\n\nnot json\n{"kind":"other","ruleId":"r1","path":"a.ts"}\n');
    ledger.append(resolved);
    expect(ledger.read()).toEqual([denied, resolved]);
  });

  it("numbers repeat denials of the same rule on the same path, and resolve resets the count", () => {
    expect(deny("r1", "a.ts", 1)).toEqual({ attempt: 1, firstAt: at(1) });
    expect(deny("r1", "a.ts", 2)).toEqual({ attempt: 2, firstAt: at(1) });
    expect(deny("r1", "b.ts", 3)).toEqual({ attempt: 1, firstAt: at(3) });
    expect(deny("r2", "a.ts", 4)).toEqual({ attempt: 1, firstAt: at(4) });
    expect(ledger.read()[1]).toMatchObject({ kind: "denied", ruleId: "r1", path: "a.ts", attempt: 2 });

    ledger.resolve({ ruleId: "r1", path: "a.ts" }, { at: at(5), source: "check" });
    expect(deny("r1", "a.ts", 6)).toEqual({ attempt: 1, firstAt: at(6) });
  });

  it("lists the latest open denial per rule+path, optionally for one path", () => {
    deny("r1", "a.ts", 1);
    deny("r1", "a.ts", 2);
    deny("r1", "b.ts", 3);
    deny("r2", "a.ts", 4);
    ledger.resolve({ ruleId: "r2", path: "a.ts" }, { at: at(5), source: "check" });
    const open = (filePath?: string) => ledger.openDenials(filePath).map((d) => `${d.ruleId}:${d.path}:${d.attempt}`);

    expect(open()).toEqual(["r1:a.ts:2", "r1:b.ts:1"]);
    expect(open("a.ts")).toEqual(["r1:a.ts:2"]);
    expect(open("c.ts")).toEqual([]);
  });

  it("lives in the local repo home, or next to the swarm blackboard when one is set", () => {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    expect(denialLedgerPath(repo)).toBe(path.join(getLocalHomeDir(repo), "denials.jsonl"));
    expect(denialLedgerPath(repo).startsWith(path.join(dir, "home") + path.sep)).toBe(true);

    process.env.CTX_BLACKBOARD = "/some/dir/blackboard.jsonl";
    expect(denialLedgerPath(repo)).toBe("/some/dir/denials.jsonl");
  });
});

describe("detectShellWrite: shell commands that write a guarded path", () => {
  const target = "src/auth/login.ts";
  const detect = (command: string) => detectShellWrite(command, [target], { repoRoot: "/repo" });

  it.each([
    "sed -i '' 's/a/b/' src/auth/login.ts",
    "sed -i.bak -e 's/a/b/' src/auth/login.ts",
    "perl -pi -e 's/a/b/' src/auth/login.ts",
    "echo x > src/auth/login.ts",
    "echo x >>src/auth/login.ts",
    "cat <<'EOF' > src/auth/login.ts\nconsole.log(1)\nEOF",
    "echo x | tee -a src/auth/login.ts",
    "cp /tmp/x.ts src/auth/login.ts",
    "mv /tmp/x.ts ./src/auth/login.ts",
    "echo x > /repo/src/auth/login.ts",
    `python3 -c "open('src/auth/login.ts','w').write('x')"`,
    `node -e "require('fs').writeFileSync('src/auth/login.ts','x')"`,
    "npm test && sed -i 's/a/b/' src/auth/login.ts",
  ])("detects a write: %s", (command) => {
    expect(detect(command)).toBe(target);
  });

  it.each([
    "cat src/auth/login.ts",
    "grep -n console src/auth/login.ts",
    "git diff src/auth/login.ts",
    "sed -n '1,5p' src/auth/login.ts",
    "cp src/auth/login.ts /tmp/copy.ts",
    "cat src/auth/login.ts > /tmp/out.txt",
    "echo x > src/ui/header.ts",
    `python3 -c "print(open('src/auth/login.ts').read())"`,
    "ls 2>&1",
    `echo "a > src/auth/login.ts"`,
  ])("ignores a read or another path: %s", (command) => {
    expect(detect(command)).toBeNull();
  });

  it("resolves relative words against cwd", () => {
    expect(detectShellWrite("sed -i 's/a/b/' auth/login.ts", [target], { repoRoot: "/repo", cwd: "/repo/src" })).toBe(target);
  });
});
