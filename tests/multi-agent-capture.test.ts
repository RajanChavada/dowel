import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverCodexTranscripts, parseCodexTranscriptFile } from "../src/capture/codex-transcript.js";
import { discoverCursorTranscripts, parseCursorTranscriptFile } from "../src/capture/cursor-transcript.js";

describe("Multi-agent transcript capture (Codex CLI & Cursor) with verbatim redaction", () => {
  let tmpDir: string;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-multi-cap-")));
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("discovers and parses Codex CLI JSONL sessions with touched files, verbatim corrections, and secret redaction", () => {
    const repoRoot = path.join(tmpDir, "my-repo");
    fs.mkdirSync(repoRoot, { recursive: true });
    const codexHome = path.join(tmpDir, ".codex");
    const sessDir = path.join(codexHome, "sessions", "2026", "11", "29");
    fs.mkdirSync(sessDir, { recursive: true });
    process.env.CODEX_HOME = codexHome;

    const sessionFile = path.join(sessDir, "rollout-123.jsonl");
    const lines = [
      JSON.stringify({
        timestamp: "2026-11-29T10:00:00Z",
        type: "session_meta",
        payload: { id: "abc-99", cwd: repoRoot, git: { branch: "feat/payments" } },
      }),
      JSON.stringify({
        timestamp: "2026-11-29T10:01:00Z",
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          input: "*** Begin Patch\n*** Update File: src/billing/refund.ts\n*** End Patch",
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-29T10:02:00Z",
        type: "event_msg",
        payload: {
          type: "user_message",
          message: "Never hardcode sk-ant-api03-1234567890abcdef1234567890abcdef and always validate refundCents as integer",
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-29T10:03:00Z",
        type: "response_item",
        payload: { type: "function_call_output", output: "Command exited with exit code 1: TypeError in refund.ts" },
      }),
    ];
    fs.writeFileSync(sessionFile, lines.join("\n") + "\n", "utf8");

    const discovered = discoverCodexTranscripts(repoRoot, 10);
    expect(discovered).toEqual([sessionFile]);

    const summary = parseCodexTranscriptFile(sessionFile, repoRoot, "my-repo");
    expect(summary.agent).toBe("codex");
    expect(summary.id).toBe("codex-abc-99");
    expect(summary.branch).toBe("feat/payments");
    expect(summary.touchedPaths).toEqual(["src/billing/refund.ts"]);
    expect(summary.redactionsApplied).toBeGreaterThan(0);
    expect(summary.corrections[0]).not.toContain("sk-ant-api03");
    expect(summary.signals[0].verbatimQuote).toContain("validate refundCents as integer");
    expect(summary.toolErrors).toHaveLength(1);
  });

  it("discovers and parses Cursor JSON transcripts locally with redaction and verbatim quotes", () => {
    const repoRoot = path.join(tmpDir, "cursor-repo");
    const trDir = path.join(repoRoot, ".cursor", "transcripts");
    fs.mkdirSync(trDir, { recursive: true });

    const trFile = path.join(trDir, "composer-42.json");
    fs.writeFileSync(
      trFile,
      JSON.stringify({
        id: "cursor-42",
        branch: "fix/seo",
        messages: [
          {
            role: "assistant",
            timestamp: "2026-11-29T11:00:00Z",
            files: ["web/lib/seo.ts"],
            text: "Updated SEO helpers",
          },
          {
            role: "user",
            timestamp: "2026-11-29T11:01:00Z",
            text: "Don't add fake ratings in JSON-LD and never leak ghp_abcdefghijklmnopqrstuvwxyz1234567890",
          },
        ],
      }),
      "utf8",
    );

    expect(discoverCursorTranscripts(repoRoot, 10)).toEqual([trFile]);
    const summary = parseCursorTranscriptFile(trFile, repoRoot, "cursor-repo");
    expect(summary.agent).toBe("cursor");
    expect(summary.branch).toBe("fix/seo");
    expect(summary.touchedPaths).toEqual(["web/lib/seo.ts"]);
    expect(summary.redactionsApplied).toBeGreaterThan(0);
    expect(summary.signals[0].verbatimQuote).toContain("fake ratings in JSON-LD");
    expect(summary.signals[0].verbatimQuote).not.toContain("ghp_");
  });
});
