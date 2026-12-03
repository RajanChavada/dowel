import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContextConfigSchema, loadConfig, saveConfig } from "../src/core/config.js";
import { ContextIndexDb } from "../src/core/index-db.js";
import { writeLesson } from "../src/core/lessons.js";
import { createWarmStore, GitRepoWarmStore, S3WarmStore } from "../src/core/store.js";
import {
  buildTeamReport,
  renderTeamReportHtml,
  renderTeamReportMarkdown,
  renderTeamReportText,
} from "../src/core/team-view.js";
import { writeDeclarativeCheck } from "../src/engine/check-generator.js";
import { initRepository } from "../src/cli/onboarding.js";
import { SessionSummary } from "../src/core/schemas.js";

describe("Company Track: GitRepoWarmStore, S3WarmStore, Team View, and upgraded CI gate", () => {
  let tmpDir: string;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-company-")));
    process.env.CTX_HOME = path.join(tmpDir, "ctx-home");
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("syncs redacted warm summaries between two teammates via GitRepoWarmStore and indexes them in FTS5", async () => {
    // Shared bare remote git repo acting as the team's warm store
    const bareRemote = path.join(tmpDir, "team-warm.git");
    execFileSync("git", ["init", "--bare", "-q", "-b", "main", bareRemote]);

    // Seed initial commit so clones start on main cleanly
    const seed = path.join(tmpDir, "seed");
    execFileSync("git", ["clone", "-q", bareRemote, seed]);
    fs.writeFileSync(path.join(seed, "README.md"), "Team warm store\n");
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"], { cwd: seed });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"], { cwd: seed });
    execFileSync("git", ["push", "-q", "-u", "origin", "main"], { cwd: seed });

    const devARepo = path.join(tmpDir, "dev-a");
    const devBRepo = path.join(tmpDir, "dev-b");
    fs.mkdirSync(devARepo, { recursive: true });
    fs.mkdirSync(devBRepo, { recursive: true });

    const cfgA = ContextConfigSchema.parse({
      repo: "acme/payments",
      storage: { warm_adapter: "git_repo", warm_path: bareRemote },
      redaction: { mode: "strict_local_before_upload", block_on_secret_match: false },
    });

    // Dev A writes a summary containing a secret -> strict_local_before_upload must redact before git push
    process.env.CTX_HOME = path.join(tmpDir, "home-a");
    const storeA = createWarmStore(devARepo, cfgA) as GitRepoWarmStore;
    const summary: SessionSummary = {
      id: "sess-a1",
      date: "2026-11-29",
      repoSlug: "acme_payments",
      agent: "claude-code",
      touchedPaths: ["src/refunds.ts"],
      summary: "Fixed idempotency key with token sk-ant-api03-1234567890abcdef1234567890abcdef",
      corrections: ["Always check RefundConflictError"],
      toolErrors: [],
      signals: [],
      redactionsApplied: 0,
      createdAt: "2026-11-29T12:00:00Z",
    };
    await storeA.writeSummary(summary);
    const pushRes = await storeA.sync();
    expect(pushRes.pushed).toBeGreaterThanOrEqual(1);

    // Dev B syncs from the shared remote and queries local FTS5 index
    process.env.CTX_HOME = path.join(tmpDir, "home-b");
    const storeB = createWarmStore(devBRepo, cfgA) as GitRepoWarmStore;
    await storeB.sync();
    const pulledList = await storeB.listSummaries(10);
    expect(pulledList).toHaveLength(1);
    expect(pulledList[0].summary).not.toContain("sk-ant-api03");
    expect(pulledList[0].redactionsApplied).toBeGreaterThan(0);

    const dbB = new ContextIndexDb(devBRepo, cfgA);
    try {
      const syncedCounts = await dbB.syncFromDisk(devBRepo, cfgA);
      expect(syncedCounts.summaries).toBe(1);
      expect(dbB.searchHistory("RefundConflictError", 5)).toHaveLength(1);
    } finally {
      dbB.close();
    }
  });

  it("enforces strict local redaction in S3WarmStore and invokes aws s3 sync cleanly", async () => {
    const repo = path.join(tmpDir, "s3-repo");
    fs.mkdirSync(repo, { recursive: true });
    const cfg = ContextConfigSchema.parse({
      repo: "acme/s3-svc",
      storage: { warm_adapter: "s3", warm_path: "s3://acme-ctx-bucket/prod" },
      redaction: { mode: "strict_local_before_upload", block_on_secret_match: true },
    });

    const calls: string[][] = [];
    const s3 = new S3WarmStore(repo, cfg, (args) => {
      calls.push(args);
      return { status: 0, stdout: "upload: a.json\n", stderr: "" };
    });

    // Unredacted secret blocked when block_on_secret_match=true
    await expect(
      s3.writeSummary({
        id: "s-bad",
        date: "2026-11-29",
        repoSlug: "acme_s3-svc",
        agent: "codex",
        touchedPaths: [],
        summary: "Leaked ghp_abcdefghijklmnopqrstuvwxyz1234567890",
        corrections: [],
        toolErrors: [],
        signals: [],
        redactionsApplied: 0,
        createdAt: "2026-11-29T12:00:00Z",
      }),
    ).rejects.toThrow("Blocked upload");

    // Clean summary writes and syncs
    await s3.writeSummary({
      id: "s-ok",
      date: "2026-11-29",
      repoSlug: "acme_s3-svc",
      agent: "codex",
      touchedPaths: ["src/app.ts"],
      summary: "Refactored handler",
      corrections: [],
      toolErrors: [],
      signals: [],
      redactionsApplied: 0,
      createdAt: "2026-11-29T12:00:00Z",
    });
    const syncRes = await s3.sync();
    expect(syncRes.pushed).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[0][1]).toBe("sync");
    expect(calls[0][2]).toBe("s3://acme-ctx-bucket/prod/acme_s3-svc/summaries/");
  });

  it("renders team enforcement report (text, markdown, html) and generates CI gate with test-count guard", async () => {
    const repo = path.join(tmpDir, "team-repo");
    fs.mkdirSync(repo, { recursive: true });
    saveConfig(
      repo,
      ContextConfigSchema.parse({
        repo: "acme/core",
        guard: { test_count_command: "npm test" },
        swarm: { seam_check_command: "npx tsc --noEmit" },
      }),
    );
    await initRepository(repo, { withCi: true });

    writeLesson(
      repo,
      {
        id: "no-raw-console",
        kind: "less_of_y",
        scope: ["src/**/*.ts"],
        recurrence: 3,
        status: "promoted",
        enforced_by: ".context/checks/no-raw-console.check.yaml",
        sources: [{ type: "pr", ref: "PR#12", date: "2026-11-20" }],
        created: "2026-11-20",
        expires: "2027-02-20",
      },
      {
        rule: "Never call console.log in production handlers",
        why: "Use structured logger",
        verbatimEvidence: ["[PR#12 src/api.ts @lead] Never call console.log in handlers"],
      },
    );
    writeDeclarativeCheck(repo, {
      id: "no-raw-console",
      lessonId: "no-raw-console",
      scope: ["src/**/*.ts"],
      exclude: ["**/*.test.ts"],
      severity: "error",
      description: "Forbid console.log in src/",
      rule: { type: "ast_forbid_call", callee: "console.log", message: "Use logger instead" },
    });

    const report = buildTeamReport(repo, loadConfig(repo), new Date("2026-11-29T00:00:00Z"));
    expect(report.summary.totalChecks).toBe(1);
    expect(report.summary.promotedLessons).toBe(1);
    expect(report.lessons[0].verbatimCount).toBe(1);
    expect(renderTeamReportText(report)).toContain("no-raw-console");
    expect(renderTeamReportMarkdown(report)).toContain("| `no-raw-console` |");
    expect(renderTeamReportHtml(report)).toContain("<!doctype html>");

    const ciYaml = fs.readFileSync(path.join(repo, ".github", "workflows", "dowel-gate.yml"), "utf8");
    expect(ciYaml).toMatch(/npm install -g https:\/\/github\.com\/RajanChavada\/dowel\/releases\/download\/v\d+\.\d+\.\d+\/rajanc-dowel-\d+\.\d+\.\d+\.tgz/);
    expect(ciYaml).toContain("- run: dowel check");
    expect(ciYaml).toContain("- run: dowel guard");
    expect(ciYaml).not.toContain("npx");
  });
});
