import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ContextConfig } from "../core/config.js";
import { Lesson, LessonKindSchema, LessonSource, SessionSummary } from "../core/schemas.js";
import { isLessonExpired, loadAllLessons, writeLesson } from "../core/lessons.js";
import { MinedPr } from "../capture/github-pr.js";
import { LlmProvider } from "../llm/provider.js";

export interface DistillResult {
  created: Lesson[];
  updated: Lesson[];
  expiredPruned: string[];
  staleWarnings: Array<{ lessonId: string; missingScope: string }>;
  readyForEnforcement: Lesson[];
}

const LlmLessonDraftSchema = z.object({
  lessons: z.array(
    z.object({
      id: z.string().regex(/^[a-z0-9-]+$/),
      kind: LessonKindSchema,
      scope: z.array(z.string().min(1)).min(1),
      rule: z.string().min(5),
      why: z.string().min(5),
      exemplar: z.string().optional(),
      sourceRef: z.string().min(1),
    }),
  ),
});

function slugifyId(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42) || "lesson";
}

function addDaysIso(date: Date, days: number): string {
  return new Date(date.getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

function inferScopeFromPaths(paths: string[]): string[] {
  if (paths.length === 0) return ["src/**/*"];
  const dirs = new Set<string>();
  for (const p of paths) {
    const dir = path.posix.dirname(p.replace(/\\/g, "/"));
    if (dir === "." || dir === "") {
      dirs.add(p);
    } else {
      dirs.add(`${dir}/**/*`);
    }
  }
  return [...dirs].slice(0, 3);
}

/**
 * Deterministic fallback extractor (works with zero LLM calls).
 * Groups repeated signals from session corrections & PR review comments.
 */
function deterministicExtractCandidates(
  summaries: SessionSummary[],
  prs: MinedPr[],
): Array<{
  id: string;
  kind: "less_of_y" | "more_of_x" | "add_z";
  scope: string[];
  rule: string;
  why: string;
  exemplar?: string;
  verbatimEvidence: string[];
  sources: LessonSource[];
}> {
  const buckets = new Map<
    string,
    {
      kind: "less_of_y" | "more_of_x" | "add_z";
      scope: Set<string>;
      rule: string;
      why: string;
      exemplar?: string;
      verbatimEvidence: Set<string>;
      sources: LessonSource[];
    }
  >();

  for (const s of summaries) {
    for (const sig of s.signals) {
      const id = slugifyId(sig.summary.split(/[.;:]/)[0] ?? sig.summary);
      const scopes = inferScopeFromPaths(sig.paths.length > 0 ? sig.paths : s.touchedPaths);
      const existing = buckets.get(id);
      const src: LessonSource = { type: "session", ref: s.id, date: s.date };
      const verbatim = `[${s.date} ${s.id}] ${(sig.verbatimQuote ?? sig.summary).replace(/\s+/g, " ").trim()}`;
      if (existing) {
        scopes.forEach((sc) => existing.scope.add(sc));
        existing.verbatimEvidence.add(verbatim);
        if (!existing.sources.some((x) => x.ref === src.ref)) existing.sources.push(src);
      } else {
        buckets.set(id, {
          kind: sig.kind,
          scope: new Set(scopes),
          rule: sig.summary,
          why: `Observed in coding session ${s.id} on ${s.date}.`,
          verbatimEvidence: new Set([verbatim]),
          sources: [src],
        });
      }
    }
  }

  for (const pr of prs) {
    for (const rc of pr.reviewComments) {
      const firstSentence = rc.body.split(/[\r\n.!?]/)[0]?.trim() ?? "";
      if (firstSentence.length < 12) continue;
      const id = slugifyId(firstSentence);
      const scopes = inferScopeFromPaths([rc.path]);
      const kind: "less_of_y" | "add_z" = /\badd\b|\binclude\b|\bmissing\b|\btest\b/i.test(firstSentence)
        ? "add_z"
        : "less_of_y";
      const src: LessonSource = { type: "pr", ref: `PR#${pr.number}`, date: pr.mergedAt.slice(0, 10) };
      const verbatim = `[PR#${pr.number} ${rc.path} @${rc.author}] ${rc.body.replace(/\s+/g, " ").trim().slice(0, 400)}`;
      const existing = buckets.get(id);
      if (existing) {
        scopes.forEach((sc) => existing.scope.add(sc));
        existing.verbatimEvidence.add(verbatim);
        if (!existing.sources.some((x) => x.ref === src.ref)) existing.sources.push(src);
      } else {
        buckets.set(id, {
          kind,
          scope: new Set(scopes),
          rule: firstSentence,
          why: `Requested by @${rc.author} in PR #${pr.number} (${rc.path}).`,
          exemplar: `PR #${pr.number} (${rc.path})`,
          verbatimEvidence: new Set([verbatim]),
          sources: [src],
        });
      }
    }
  }

  return [...buckets.entries()].map(([id, b]) => ({
    id,
    kind: b.kind,
    scope: [...b.scope],
    rule: b.rule,
    why: b.why,
    exemplar: b.exemplar,
    verbatimEvidence: [...b.verbatimEvidence].slice(0, 8),
    sources: b.sources,
  }));
}

export async function runDistill(options: {
  repoRoot: string;
  config: ContextConfig;
  summaries: SessionSummary[];
  prs?: MinedPr[];
  llm?: LlmProvider;
  now?: Date;
}): Promise<DistillResult> {
  const { repoRoot, config, summaries, prs = [], llm } = options;
  const now = options.now ?? new Date();
  const todayIso = now.toISOString().slice(0, 10);
  const expiryIso = addDaysIso(now, config.promotion.lesson_expiry_days);

  const existingList = loadAllLessons(repoRoot);
  const existingMap = new Map<string, Lesson>(existingList.map((l) => [l.id, l]));

  const expiredPruned: string[] = [];
  const staleWarnings: Array<{ lessonId: string; missingScope: string }> = [];

  for (const lesson of existingList) {
    if (isLessonExpired(lesson, now) && lesson.status !== "promoted") {
      expiredPruned.push(lesson.id);
      if (fs.existsSync(lesson.filePath)) {
        fs.unlinkSync(lesson.filePath);
      }
      existingMap.delete(lesson.id);
      continue;
    }

    // Freshness check: flag concrete non-glob file paths that no longer exist
    for (const sc of lesson.scope) {
      if (!/[*?[\]{}]/.test(sc) && !fs.existsSync(path.join(repoRoot, sc))) {
        staleWarnings.push({ lessonId: lesson.id, missingScope: sc });
      }
    }
  }

  let candidates = deterministicExtractCandidates(summaries, prs);

  // If an LLM provider is configured & available, synthesize cleaner deduplicated lessons
  if (llm?.isAvailable && (summaries.length > 0 || prs.length > 0)) {
    const prompt = [
      "You are distilling coding-agent sessions and PR review comments into short, concrete repo lessons.",
      "Classify each lesson as less_of_y (repeated correction), more_of_x (exemplar PR pattern), or add_z (recurring reviewer request).",
      "Return ONLY JSON matching { lessons: [{ id, kind, scope, rule, why, exemplar?, sourceRef }] }.",
      "Existing lesson IDs (reuse ID to increment recurrence if same concept):",
      JSON.stringify([...existingMap.keys()]),
      "Redacted session signals:",
      JSON.stringify(summaries.flatMap((s) => s.signals).slice(0, 40)),
      "PR review comments:",
      JSON.stringify(
        prs.flatMap((p) => p.reviewComments.map((c) => ({ pr: `PR#${p.number}`, path: c.path, body: c.body }))).slice(0, 40),
      ),
    ].join("\n\n");

    const llmRes = await llm.completeJson(prompt, LlmLessonDraftSchema);
    // A lesson source must be one of the inputs and carry that input's own date (not today's),
    // so every lesson can be audited against a temporal cutoff. Drafts citing anything else are dropped.
    const sourceDates = new Map<string, string>([
      ...summaries.map((s) => [s.id, s.date] as [string, string]),
      ...prs.map((p) => [`PR#${p.number}`, p.mergedAt.slice(0, 10)] as [string, string]),
    ]);
    const verbatimBySource = new Map<string, string[]>();
    for (const s of summaries) {
      verbatimBySource.set(
        s.id,
        s.signals.map((sig) => `[${s.date} ${s.id}] ${(sig.verbatimQuote ?? sig.summary).replace(/\s+/g, " ").trim()}`),
      );
    }
    for (const p of prs) {
      verbatimBySource.set(
        `PR#${p.number}`,
        p.reviewComments.map((c) => `[PR#${p.number} ${c.path} @${c.author}] ${c.body.replace(/\s+/g, " ").trim().slice(0, 400)}`),
      );
    }
    candidates = llmRes.data.lessons
      .filter((d) => sourceDates.has(d.sourceRef))
      .map((d) => ({
        id: d.id,
        kind: d.kind,
        scope: d.scope,
        rule: d.rule,
        why: d.why,
        exemplar: d.exemplar,
        verbatimEvidence: (verbatimBySource.get(d.sourceRef) ?? []).slice(0, 8),
        sources: [
          {
            type: d.sourceRef.startsWith("PR#") ? "pr" : "session",
            ref: d.sourceRef,
            date: sourceDates.get(d.sourceRef)!,
          },
        ],
      }));
  }

  const created: Lesson[] = [];
  const updated: Lesson[] = [];

  for (const cand of candidates) {
    const prev = existingMap.get(cand.id);
    if (prev) {
      const mergedSources = [...prev.sources];
      let addedCount = 0;
      for (const s of cand.sources) {
        if (!mergedSources.some((x) => x.type === s.type && x.ref === s.ref)) {
          mergedSources.push(s);
          addedCount++;
        }
      }
      if (addedCount > 0) {
        const nextRecurrence = prev.recurrence + addedCount;
        const mergedVerbatim = [...new Set([...(prev.verbatimEvidence ?? []), ...cand.verbatimEvidence])].slice(0, 10);
        const written = writeLesson(
          repoRoot,
          {
            id: prev.id,
            kind: prev.kind,
            scope: [...new Set([...prev.scope, ...cand.scope])],
            recurrence: nextRecurrence,
            status: prev.status,
            enforced_by: prev.enforced_by,
            sources: mergedSources,
            created: prev.created,
            expires: expiryIso,
          },
          { rule: prev.rule, why: prev.why, exemplar: prev.exemplar ?? cand.exemplar, verbatimEvidence: mergedVerbatim },
        );
        existingMap.set(written.id, written);
        updated.push(written);
      }
    } else {
      const written = writeLesson(
        repoRoot,
        {
          id: cand.id,
          kind: cand.kind,
          scope: cand.scope,
          recurrence: cand.sources.length,
          status: "active",
          sources: cand.sources,
          created: todayIso,
          expires: expiryIso,
        },
        { rule: cand.rule, why: cand.why, exemplar: cand.exemplar, verbatimEvidence: cand.verbatimEvidence },
      );
      existingMap.set(written.id, written);
      created.push(written);
    }
  }

  const readyForEnforcement = [...existingMap.values()].filter(
    (l) => l.status === "active" && !l.enforced_by && l.recurrence >= config.promotion.enforce_after_recurrences,
  );

  return { created, updated, expiredPruned, staleWarnings, readyForEnforcement };
}
