import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { evaluateChecksOnFiles } from "../src/engine/check-runner.js";
import { DeclarativeCheck } from "../src/core/schemas.js";

describe("deterministic check runner (AST + import + paired test contract)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("catches forbidden AST calls inside matching functions and ignores clean code", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-checks-"));
    dirs.push(repo);
    fs.mkdirSync(path.join(repo, "src", "billing"), { recursive: true });

    fs.writeFileSync(
      path.join(repo, "src", "billing", "ledger.ts"),
      [
        "export async function withTxRefund(pool: any) {",
        "  const tx = await pool.begin();",
        "  return tx;",
        "}",
        "export async function standaloneInit(pool: any) {",
        "  return pool.begin();",
        "}",
      ].join("\n"),
      "utf8",
    );

    const check: DeclarativeCheck = {
      id: "no-nested-tx",
      lessonId: "billing-nested-tx",
      scope: ["src/billing/**/*.ts"],
      exclude: ["**/*.test.ts"],
      severity: "error",
      description: "Never call pool.begin() inside withTx* functions.",
      rule: {
        type: "ast_forbid_call",
        callee: "pool.begin",
        insideFunctionMatching: "^withTx",
        message: "Nested pool.begin() inside WithTx exhausts connection pool.",
        fixHint: "Reuse the incoming tx handle instead.",
      },
    };

    const violations = evaluateChecksOnFiles(repo, [check]);
    expect(violations).toHaveLength(1);
    expect(violations[0].file).toBe("src/billing/ledger.ts");
    expect(violations[0].line).toBe(2);
  });

  it("enforces paired test contracts for API route files", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-paired-"));
    dirs.push(repo);
    fs.mkdirSync(path.join(repo, "src", "api"), { recursive: true });

    fs.writeFileSync(path.join(repo, "src", "api", "orders.ts"), "export const listOrders = () => [];\n", "utf8");
    fs.writeFileSync(path.join(repo, "src", "api", "orders.test.ts"), "expect(res.items).toEqual([]);\n", "utf8");
    fs.writeFileSync(path.join(repo, "src", "api", "invoices.ts"), "export const listInvoices = () => [];\n", "utf8");

    const check: DeclarativeCheck = {
      id: "require-empty-list-test",
      lessonId: "api-empty-list",
      scope: ["src/api/*.ts"],
      exclude: ["**/*.test.ts"],
      severity: "error",
      description: "Collection routes must have an empty-list [] test.",
      rule: {
        type: "paired_test_require",
        testFileSuffix: ".test.ts",
        requiredPatternInTest: "\\[\\s*\\]",
        message: "Missing empty-list [] test fixture.",
      },
    };

    const violations = evaluateChecksOnFiles(repo, [check]);
    expect(violations).toHaveLength(1);
    expect(violations[0].file).toBe("src/api/invoices.ts");
  });

  describe("ast_forbid_node", () => {
    const awaitedCancel = (kind = "AwaitExpression"): DeclarativeCheck => ({
      id: "no-awaited-cancel",
      lessonId: "cancel-fire-and-forget",
      scope: ["source/**/*.ts"],
      exclude: [],
      severity: "error",
      description: "Stream cancellation is fire-and-forget.",
      rule: { type: "ast_forbid_node", kind, textPattern: "^await\\s+[\\w.#?!]+\\.cancel\\(", message: "Do not await cancel()." },
    });

    const linesFlagged = (source: string[], check = awaitedCancel()): number[] => {
      const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-node-"));
      dirs.push(repo);
      fs.mkdirSync(path.join(repo, "source"));
      fs.writeFileSync(path.join(repo, "source", "a.ts"), source.join("\n"), "utf8");
      return evaluateChecksOnFiles(repo, [check]).map((v) => v.line);
    };

    it("flags an awaited cancel and passes the fire-and-forget form", () => {
      expect(
        linesFlagged([
          "export async function f(a: Response) {",
          "  await a.body?.cancel();",
          "  void a.body?.cancel();",
          "}",
        ]),
      ).toEqual([2]);
    });

    it("matches syntax only: comments, strings and other node kinds are ignored", () => {
      expect(
        linesFlagged([
          "export async function f(a: Response) {",
          "  // await a.body.cancel();",
          "  const doc = 'await a.body.cancel()';",
          "  await a.text();",
          "  return doc;",
          "}",
        ]),
      ).toEqual([]);
    });

    it("reports a nested match once, at the outermost node", () => {
      expect(
        linesFlagged([
          "export async function f(a: any, b: any) {",
          "  await a.stream.cancel(",
          "    await b.stream.cancel(),",
          "  );",
          "}",
        ]),
      ).toEqual([2]);
    });

    it("rejects a kind that is not a ts.SyntaxKind name instead of silently matching nothing", () => {
      expect(() => linesFlagged(["await a.body.cancel();"], awaitedCancel("AwaitExpresion"))).toThrow(/unknown ts\.SyntaxKind/);
    });
  });
});
