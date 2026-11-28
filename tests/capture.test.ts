import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { parseClaudeTranscriptFile } from "../src/capture/claude-transcript.js";

describe("parseClaudeTranscriptFile", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("extracts touched files, corrections, tool errors, and redacts embedded secrets", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-transcript-"));
    dirs.push(dir);
    const repoRoot = path.join(dir, "my-repo");
    fs.mkdirSync(repoRoot, { recursive: true });

    const jsonlPath = path.join(dir, "session-abc.jsonl");
    const lines = [
      JSON.stringify({
        type: "user",
        timestamp: "2026-11-26T10:00:00Z",
        sessionId: "sess-001",
        gitBranch: "feat/invoices",
        message: {
          role: "user",
          content: "Add GET /invoices using key sk-ant-api03-secretvalue1234567890abcdef",
        },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-11-26T10:00:10Z",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              name: "Edit",
              input: { file_path: path.join(repoRoot, "src/api/invoices.ts") },
            },
          ],
          usage: { input_tokens: 500, output_tokens: 120 },
        },
      }),
      JSON.stringify({
        type: "user",
        timestamp: "2026-11-26T10:01:00Z",
        message: {
          role: "user",
          content: "Stop adding wrapper helpers; simplify the caller directly and always include an empty-list test.",
        },
      }),
    ];
    fs.writeFileSync(jsonlPath, lines.join("\n") + "\n", "utf8");

    const summary = parseClaudeTranscriptFile(jsonlPath, repoRoot, "my-repo");

    expect(summary.id).toBe("sess-001");
    expect(summary.date).toBe("2026-11-26");
    expect(summary.branch).toBe("feat/invoices");
    expect(summary.touchedPaths).toEqual(["src/api/invoices.ts"]);
    expect(summary.redactionsApplied).toBeGreaterThanOrEqual(1);
    expect(summary.summary).not.toContain("sk-ant-api03-secretvalue");
    expect(summary.corrections).toHaveLength(1);
    expect(summary.signals).toHaveLength(1);
    expect(summary.tokenUsage).toEqual({ input: 500, output: 120 });
  });
});
