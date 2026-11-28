import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { loadConfig, saveConfig, ContextConfigSchema } from "../src/core/config.js";
import { writeLesson, loadAllLessons } from "../src/core/lessons.js";
import { LocalWarmStore } from "../src/core/store.js";
import { ContextIndexDb } from "../src/core/index-db.js";
import { assembleJitContext } from "../src/runtime/router.js";

describe("lessons, SQLite index, and JIT context router", () => {
  let tmpRepo: string;
  let tmpHome: string;
  let prevCtxHome: string | undefined;

  beforeEach(() => {
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-test-repo-"));
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-test-home-"));
    prevCtxHome = process.env.CTX_HOME;
    process.env.CTX_HOME = tmpHome;

    saveConfig(tmpRepo, ContextConfigSchema.parse({ repo: "acme/demo" }));
    fs.writeFileSync(path.join(tmpRepo, ".context", "always.md"), "# Invariants\n- Run tests.\n", "utf8");
  });

  afterEach(() => {
    if (prevCtxHome === undefined) delete process.env.CTX_HOME;
    else process.env.CTX_HOME = prevCtxHome;
    fs.rmSync(tmpRepo, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it("matches only path-scoped non-expired lessons and searches Warm summaries via FTS5", async () => {
    writeLesson(
      tmpRepo,
      {
        id: "api-empty-list",
        kind: "add_z",
        scope: ["src/api/**/*.ts"],
        recurrence: 3,
        status: "active",
        sources: [{ type: "pr", ref: "PR#12", date: "2026-11-20" }],
        created: "2026-11-20",
        expires: "2099-01-01",
      },
      {
        rule: "Include an empty-list [] test for every collection route.",
        why: "Avoids pagination crashes on empty tables.",
        exemplar: "PR #12 (src/api/orders.test.ts)",
      },
    );

    writeLesson(
      tmpRepo,
      {
        id: "expired-old-rule",
        kind: "less_of_y",
        scope: ["src/api/**/*.ts"],
        recurrence: 1,
        status: "active",
        sources: [{ type: "session", ref: "s1", date: "2024-01-01" }],
        created: "2024-01-01",
        expires: "2024-06-01",
      },
      {
        rule: "Outdated rule that should never load.",
        why: "Expired.",
      },
    );

    expect(loadAllLessons(tmpRepo)).toHaveLength(2);

    const config = loadConfig(tmpRepo);
    const warm = new LocalWarmStore(tmpRepo, config);
    await warm.writeSummary({
      id: "sess-42",
      date: "2026-11-25",
      repoSlug: "acme_demo",
      branch: "fix/pool-deadlock",
      agent: "claude-code",
      touchedPaths: ["src/billing/ledger.ts"],
      summary: "Fixed Postgres pool deadlock caused by nested pool.Begin() inside WithTx.",
      corrections: ["Never call pool.Begin() inside WithTx"],
      toolErrors: [],
      signals: [],
      redactionsApplied: 0,
      createdAt: "2026-11-25T10:00:00Z",
    });

    const db = new ContextIndexDb(tmpRepo, config);
    try {
      const counts = await db.syncFromDisk(tmpRepo, config);
      expect(counts.lessons).toBe(2);
      expect(counts.summaries).toBe(1);

      const historyHits = db.searchHistory("deadlock", 5);
      expect(historyHits).toHaveLength(1);
      expect(historyHits[0].id).toBe("sess-42");
    } finally {
      db.close();
    }

    // Matching path loads only the non-expired api lesson
    const apiCtx = await assembleJitContext({
      repoRoot: tmpRepo,
      config,
      paths: ["src/api/routes/invoices.ts"],
    });
    expect(apiCtx.matchedLessons.map((l) => l.id)).toEqual(["api-empty-list"]);
    expect(apiCtx.formattedText).toContain("empty-list []");

    // Unrelated frontend path loads 0 lessons (0 token tax)
    const uiCtx = await assembleJitContext({
      repoRoot: tmpRepo,
      config,
      paths: ["src/ui/Button.tsx"],
    });
    expect(uiCtx.matchedLessons).toHaveLength(0);
    expect(uiCtx.formattedText).toBe("");
  });
});
