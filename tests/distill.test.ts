import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { ContextConfigSchema, loadConfig, saveConfig } from "../src/core/config.js";
import { writeLesson, loadAllLessons } from "../src/core/lessons.js";
import { runDistill } from "../src/engine/distill.js";
import { generateCheckFromLesson, markLessonPromoted, writeDeclarativeCheck } from "../src/engine/check-generator.js";
import { runRepoChecks } from "../src/engine/check-runner.js";
import { SessionSummary } from "../src/core/schemas.js";

describe("distill engine, expiry pruning, and deterministic check promotion", () => {
  let tmpRepo: string;

  beforeEach(() => {
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-distill-"));
    saveConfig(
      tmpRepo,
      ContextConfigSchema.parse({
        repo: "acme/api",
        promotion: { enforce_after_recurrences: 2, lesson_expiry_days: 90, max_false_positives_on_main: 0 },
      }),
    );
  });

  afterEach(() => {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  });

  it("prunes expired lessons, tracks recurrence across sessions, and compiles recurring lessons into checks", async () => {
    // Seed 1 expired lesson to verify pruning
    writeLesson(
      tmpRepo,
      {
        id: "stale-old-lesson",
        kind: "less_of_y",
        scope: ["src/deleted-file.ts"],
        recurrence: 1,
        status: "active",
        sources: [{ type: "session", ref: "s0", date: "2024-01-01" }],
        created: "2024-01-01",
        expires: "2024-03-01",
      },
      { rule: "Old expired rule", why: "Outdated" },
    );

    const summaries: SessionSummary[] = [
      {
        id: "s1",
        date: "2026-11-24",
        repoSlug: "acme_api",
        agent: "claude-code",
        touchedPaths: ["src/billing/charge.ts"],
        summary: "Fixed logging leak",
        corrections: ["Never call console.log() in billing handlers"],
        toolErrors: [],
        signals: [
          {
            kind: "less_of_y",
            paths: ["src/billing/charge.ts"],
            summary: "Never call console.log() in billing handlers",
          },
        ],
        redactionsApplied: 0,
        createdAt: "2026-11-24T12:00:00Z",
      },
      {
        id: "s2",
        date: "2026-11-25",
        repoSlug: "acme_api",
        agent: "claude-code",
        touchedPaths: ["src/billing/refund.ts"],
        summary: "Removed console.log again",
        corrections: ["Never call console.log() in billing handlers"],
        toolErrors: [],
        signals: [
          {
            kind: "less_of_y",
            paths: ["src/billing/refund.ts"],
            summary: "Never call console.log() in billing handlers",
          },
        ],
        redactionsApplied: 0,
        createdAt: "2026-11-25T12:00:00Z",
      },
    ];

    const config = loadConfig(tmpRepo);
    const res = await runDistill({ repoRoot: tmpRepo, config, summaries });

    expect(res.expiredPruned).toEqual(["stale-old-lesson"]);
    expect(res.created).toHaveLength(1);
    expect(res.readyForEnforcement).toHaveLength(1);

    const lesson = res.readyForEnforcement[0];
    const generated = await generateCheckFromLesson(lesson);
    expect(generated).not.toBeNull();
    expect(generated!.rule.type).toBe("ast_forbid_call");

    const checkPath = writeDeclarativeCheck(tmpRepo, generated!);
    markLessonPromoted(tmpRepo, lesson, path.relative(tmpRepo, checkPath));

    expect(loadAllLessons(tmpRepo)[0].status).toBe("promoted");

    // Verify generated check actually catches violations on disk
    fs.mkdirSync(path.join(tmpRepo, "src", "billing"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRepo, "src", "billing", "payout.ts"),
      "export function payout(id: string) { console.log(id); }\n",
      "utf8",
    );
    const violations = runRepoChecks(tmpRepo);
    expect(violations).toHaveLength(1);
    expect(violations[0].file).toBe("src/billing/payout.ts");
  });

  it("preserves verbatim redacted evidence quotes in lesson markdown for exact-identifier recall", async () => {
    const verbatimQuote = "Never use RefundConflictError without exporting it from src/index.ts (code REFUND_CONFLICT_409)";
    const summaries: SessionSummary[] = [
      {
        id: "s-verbatim",
        date: "2026-11-29",
        repoSlug: "acme_api",
        agent: "claude-code",
        touchedPaths: ["src/index.ts"],
        summary: "Exported RefundConflictError",
        corrections: [verbatimQuote],
        toolErrors: [],
        signals: [
          {
            kind: "less_of_y",
            paths: ["src/index.ts"],
            summary: "Never omit RefundConflictError from barrel",
            verbatimQuote,
          },
        ],
        redactionsApplied: 0,
        createdAt: "2026-11-29T10:00:00Z",
      },
    ];

    const config = loadConfig(tmpRepo);
    const res = await runDistill({ repoRoot: tmpRepo, config, summaries });
    expect(res.created).toHaveLength(1);
    const reloaded = loadAllLessons(tmpRepo).find((l) => l.id === res.created[0].id);
    expect(reloaded?.verbatimEvidence?.[0]).toContain("REFUND_CONFLICT_409");
    expect(fs.readFileSync(reloaded!.filePath, "utf8")).toContain("## Verbatim Evidence");
  });
});
