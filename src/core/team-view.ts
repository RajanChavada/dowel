import fs from "node:fs";
import path from "node:path";
import { ContextConfig, getContextDir } from "./config.js";
import { isLessonExpired, loadAllLessons } from "./lessons.js";
import { DeclarativeCheck, Lesson } from "./schemas.js";
import { loadAllChecks } from "../engine/check-generator.js";

export interface TeamReport {
  repo: string;
  generatedAt: string;
  warmAdapter: string;
  guardCommand: string | null;
  seamCommand: string | null;
  checks: Array<{
    id: string;
    lessonId: string;
    type: string;
    severity: string;
    scope: string[];
    description: string;
  }>;
  lessons: Array<{
    id: string;
    kind: string;
    status: string;
    recurrence: number;
    scope: string[];
    enforcedBy: string | null;
    expires: string;
    expired: boolean;
    verbatimCount: number;
    rule: string;
  }>;
  summary: {
    totalChecks: number;
    totalLessons: number;
    promotedLessons: number;
    activeLessons: number;
    expiringSoonLessons: number;
    latestDevSimVerdict: string | null;
  };
}

function readLatestDevSimVerdict(repoRoot: string): string | null {
  const p = path.join(getContextDir(repoRoot), "evals", "devsim-scorecard.json");
  if (!fs.existsSync(p)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as {
      runs?: Array<{ label: string; trials: number; ctx?: { stage2E2ePassRate?: number; e2ePassRate?: number } }>;
    };
    const last = raw.runs?.[raw.runs.length - 1];
    if (!last?.ctx) return null;
    const s2 = last.ctx.stage2E2ePassRate !== undefined ? `${Math.round(last.ctx.stage2E2ePassRate * 100)}%` : "n/a";
    const fin = last.ctx.e2ePassRate !== undefined ? `${Math.round(last.ctx.e2ePassRate * 100)}%` : "n/a";
    return `${last.label} (${last.trials} trial(s)): Stage2 E2E ${s2}, Final E2E ${fin}`;
  } catch {
    return null;
  }
}

export function buildTeamReport(repoRoot: string, config: ContextConfig, now: Date = new Date()): TeamReport {
  const checks: DeclarativeCheck[] = loadAllChecks(repoRoot);
  const lessons: Lesson[] = loadAllLessons(repoRoot);
  const soonCutoff = now.getTime() + 14 * 86_400_000;

  const lessonRows = lessons.map((l) => {
    const expired = isLessonExpired(l, now);
    return {
      id: l.id,
      kind: l.kind,
      status: l.status,
      recurrence: l.recurrence,
      scope: l.scope,
      enforcedBy: l.enforced_by ?? null,
      expires: l.expires,
      expired,
      verbatimCount: l.verbatimEvidence?.length ?? 0,
      rule: l.rule,
    };
  });

  const expiringSoon = lessonRows.filter((l) => {
    if (l.status === "promoted" || l.expired) return false;
    const exp = Date.parse(l.expires);
    return !Number.isNaN(exp) && exp <= soonCutoff;
  }).length;

  return {
    repo: config.repo,
    generatedAt: now.toISOString(),
    warmAdapter: config.storage.warm_adapter,
    guardCommand: config.guard.test_count_command ?? null,
    seamCommand: config.swarm.seam_check_command ?? null,
    checks: checks.map((c) => ({
      id: c.id,
      lessonId: c.lessonId,
      type: c.rule.type,
      severity: c.severity,
      scope: c.scope,
      description: c.description,
    })),
    lessons: lessonRows,
    summary: {
      totalChecks: checks.length,
      totalLessons: lessonRows.length,
      promotedLessons: lessonRows.filter((l) => l.status === "promoted").length,
      activeLessons: lessonRows.filter((l) => l.status === "active" && !l.expired).length,
      expiringSoonLessons: expiringSoon,
      latestDevSimVerdict: readLatestDevSimVerdict(repoRoot),
    },
  };
}

export function renderTeamReportText(report: TeamReport): string {
  const lines = [
    `Team Enforcement & Context View (${report.repo})`,
    `  Warm Store    : ${report.warmAdapter}`,
    `  Seam Check    : ${report.seamCommand ?? "(unset)"}`,
    `  Test Guard    : ${report.guardCommand ?? "(unset)"}`,
    `  Enforced Rules: ${report.summary.totalChecks} deterministic check(s)`,
    `  Lessons       : ${report.summary.totalLessons} total (${report.summary.promotedLessons} promoted, ${report.summary.activeLessons} active, ${report.summary.expiringSoonLessons} expiring <=14d)`,
  ];
  if (report.summary.latestDevSimVerdict) {
    lines.push(`  Latest DevSim : ${report.summary.latestDevSimVerdict}`);
  }
  if (report.checks.length > 0) {
    lines.push("", "Enforced Checks (.context/checks/):");
    for (const c of report.checks) {
      lines.push(`  - [${c.severity}] ${c.id} (${c.type}) scope=[${c.scope.join(", ")}] — ${c.description}`);
    }
  }
  if (report.lessons.length > 0) {
    lines.push("", "Committed Lessons (.context/lessons/):");
    for (const l of report.lessons) {
      const badge = l.enforcedBy ? `enforced:${l.enforcedBy}` : l.status;
      lines.push(`  - ${l.id} (${badge}, rec=${l.recurrence}, verbatim=${l.verbatimCount}, exp=${l.expires}) — ${l.rule}`);
    }
  }
  return lines.join("\n");
}

export function renderTeamReportMarkdown(report: TeamReport): string {
  const lines = [
    `# Team Enforcement & Lessons — \`${report.repo}\``,
    "",
    `- **Warm Store:** \`${report.warmAdapter}\``,
    `- **Seam Check:** ${report.seamCommand ? `\`${report.seamCommand}\`` : "_unset_"}`,
    `- **Pinned Test-Count Guard:** ${report.guardCommand ? `\`${report.guardCommand}\`` : "_unset_"}`,
    `- **Enforced Checks:** ${report.summary.totalChecks} | **Lessons:** ${report.summary.totalLessons} (${report.summary.promotedLessons} promoted, ${report.summary.activeLessons} active, ${report.summary.expiringSoonLessons} expiring soon)`,
  ];
  if (report.summary.latestDevSimVerdict) {
    lines.push(`- **Latest DevSim Ratchet:** ${report.summary.latestDevSimVerdict}`);
  }

  lines.push("", "## Enforced Deterministic Checks", "");
  if (report.checks.length === 0) {
    lines.push("_No deterministic checks committed in `.context/checks/` yet._");
  } else {
    lines.push("| Check ID | Type | Severity | Scope | Description |", "| :--- | :--- | :---: | :--- | :--- |");
    for (const c of report.checks) {
      lines.push(`| \`${c.id}\` | \`${c.type}\` | ${c.severity} | \`${c.scope.join(", ")}\` | ${c.description} |`);
    }
  }

  lines.push("", "## Committed Lessons", "");
  if (report.lessons.length === 0) {
    lines.push("_No committed lessons in `.context/lessons/` yet._");
  } else {
    lines.push("| Lesson | Status | Recurrence | Verbatim Quotes | Expires | Scope | Rule |", "| :--- | :---: | :---: | :---: | :---: | :--- | :--- |");
    for (const l of report.lessons) {
      const st = l.enforcedBy ? `promoted (\`${l.enforcedBy}\`)` : l.status;
      lines.push(`| \`${l.id}\` | ${st} | ${l.recurrence} | ${l.verbatimCount} | ${l.expires} | \`${l.scope.join(", ")}\` | ${l.rule} |`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderTeamReportHtml(report: TeamReport): string {
  const checkRows = report.checks
    .map(
      (c) =>
        `<tr><td><code>${escapeHtml(c.id)}</code></td><td><code>${escapeHtml(c.type)}</code></td><td>${escapeHtml(c.severity)}</td><td><code>${escapeHtml(c.scope.join(", "))}</code></td><td>${escapeHtml(c.description)}</td></tr>`,
    )
    .join("");
  const lessonRows = report.lessons
    .map(
      (l) =>
        `<tr><td><code>${escapeHtml(l.id)}</code></td><td>${escapeHtml(l.enforcedBy ? `promoted (${l.enforcedBy})` : l.status)}</td><td>${l.recurrence}</td><td>${l.verbatimCount}</td><td>${escapeHtml(l.expires)}</td><td>${escapeHtml(l.rule)}</td></tr>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>ctx team — ${escapeHtml(report.repo)}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;color:#111}table{border-collapse:collapse;width:100%;margin:1rem 0}th,td{border:1px solid #ddd;padding:.5rem .75rem;text-align:left}th{background:#f5f5f5}code{background:#f3f4f6;padding:.1rem .3rem;border-radius:3px}</style>
</head>
<body>
<h1>Team Enforcement &amp; Lessons: <code>${escapeHtml(report.repo)}</code></h1>
<p><strong>Checks:</strong> ${report.summary.totalChecks} &middot; <strong>Lessons:</strong> ${report.summary.totalLessons} (${report.summary.promotedLessons} promoted, ${report.summary.activeLessons} active) &middot; <strong>Warm Store:</strong> <code>${escapeHtml(report.warmAdapter)}</code></p>
<h2>Enforced Checks</h2>
<table><thead><tr><th>ID</th><th>Type</th><th>Severity</th><th>Scope</th><th>Description</th></tr></thead><tbody>${checkRows || '<tr><td colspan="5">None</td></tr>'}</tbody></table>
<h2>Committed Lessons</h2>
<table><thead><tr><th>ID</th><th>Status</th><th>Recurrence</th><th>Verbatim</th><th>Expires</th><th>Rule</th></tr></thead><tbody>${lessonRows || '<tr><td colspan="6">None</td></tr>'}</tbody></table>
</body>
</html>
`;
}
