import { z } from "zod";

export const LessonKindSchema = z.enum(["less_of_y", "more_of_x", "add_z"]);
export type LessonKind = z.infer<typeof LessonKindSchema>;

export const LessonStatusSchema = z.enum(["candidate", "active", "promoted", "expired"]);
export type LessonStatus = z.infer<typeof LessonStatusSchema>;

export const LessonSourceSchema = z.object({
  type: z.enum(["pr", "session", "commit"]),
  ref: z.string().min(1),
  date: z.string().min(1),
});
export type LessonSource = z.infer<typeof LessonSourceSchema>;

export const LessonFrontmatterSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "Lesson id must be kebab-case"),
  kind: LessonKindSchema,
  scope: z.array(z.string().min(1)).min(1),
  recurrence: z.number().int().min(1).default(1),
  status: LessonStatusSchema.default("active"),
  enforced_by: z.string().optional(),
  sources: z.array(LessonSourceSchema).min(1),
  created: z.string(),
  expires: z.string(),
});
export type LessonFrontmatter = z.infer<typeof LessonFrontmatterSchema>;

export interface Lesson extends LessonFrontmatter {
  filePath: string;
  rule: string;
  why: string;
  exemplar?: string;
  verbatimEvidence?: string[];
  rawBody: string;
  estimatedTokens: number;
}

export const SessionSignalSchema = z.object({
  kind: LessonKindSchema,
  paths: z.array(z.string()).default([]),
  summary: z.string().min(1),
  verbatimQuote: z.string().optional(),
  evidence: z.string().optional(),
});
export type SessionSignal = z.infer<typeof SessionSignalSchema>;

export const SessionSummarySchema = z.object({
  id: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  repoSlug: z.string().min(1),
  branch: z.string().optional(),
  agent: z.enum(["claude-code", "codex", "cursor", "swarm", "unknown"]).default("claude-code"),
  touchedPaths: z.array(z.string()).default([]),
  summary: z.string().min(1),
  corrections: z.array(z.string()).default([]),
  toolErrors: z.array(z.string()).default([]),
  signals: z.array(SessionSignalSchema).default([]),
  redactionsApplied: z.number().int().min(0).default(0),
  tokenUsage: z.object({
    input: z.number().int().min(0).default(0),
    output: z.number().int().min(0).default(0),
  }).optional(),
  createdAt: z.string(),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const CheckRuleSpecSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("regex_forbid"),
    pattern: z.string().min(1),
    flags: z.string().default("g"),
    message: z.string().min(1),
    fixHint: z.string().optional(),
  }),
  z.object({
    type: z.literal("ast_forbid_call"),
    callee: z.string().min(1),
    insideFunctionMatching: z.string().optional(),
    message: z.string().min(1),
    fixHint: z.string().optional(),
  }),
  z.object({
    type: z.literal("ast_forbid_import"),
    modulePattern: z.string().min(1),
    message: z.string().min(1),
    fixHint: z.string().optional(),
  }),
  z.object({
    type: z.literal("ast_forbid_instanceof"),
    classPattern: z.string().min(1),
    message: z.string().min(1),
    fixHint: z.string().optional(),
  }),
  // Flags every AST node of one syntax kind (a ts.SyntaxKind name, e.g. "AwaitExpression")
  // whose source text matches textPattern. Comments and other node kinds never match.
  z.object({
    type: z.literal("ast_forbid_node"),
    kind: z.string().min(1),
    textPattern: z.string().min(1),
    message: z.string().min(1),
    fixHint: z.string().optional(),
  }),
  z.object({
    type: z.literal("paired_test_require"),
    testFileSuffix: z.string().default(".test.ts"),
    requiredPatternInTest: z.string().min(1),
    message: z.string().min(1),
    fixHint: z.string().optional(),
  }),
]);
export type CheckRuleSpec = z.infer<typeof CheckRuleSpecSchema>;

export const DeclarativeCheckSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  lessonId: z.string().min(1),
  scope: z.array(z.string().min(1)).min(1),
  exclude: z.array(z.string()).default(["**/*.test.ts", "**/*.spec.ts", "**/dist/**"]),
  severity: z.enum(["error", "warning"]).default("error"),
  description: z.string().min(1),
  sourceRef: z.string().optional(),
  rule: CheckRuleSpecSchema,
});
export type DeclarativeCheck = z.infer<typeof DeclarativeCheckSchema>;

export interface CheckViolation {
  checkId: string;
  lessonId: string;
  file: string;
  line: number;
  severity: "error" | "warning";
  message: string;
  fixHint?: string;
  sourceRef?: string;
}

export const ReplayRunRecordSchema = z.object({
  date: z.string(),
  commit: z.string(),
  agent: z.string(),
  heldOutPrCount: z.number().int().min(0),
  metrics: z.object({
    // Fraction of PRs fully resolved: every fail-to-pass case passes and no pass-to-pass case regresses.
    hiddenTestPassBaseline: z.number(),
    hiddenTestPassWithLayer: z.number(),
    // Per-PR score = fail-to-pass pass fraction, or 0 if the arm broke any pass-to-pass case.
    // Primary metric: mean over PRs of (with-layer minus baseline) score, with its paired bootstrap 95% CI.
    pairedDiff: z.number(),
    ci95: z.tuple([z.number(), z.number()]),
    // Mean per-PR score per arm.
    testCasePassBaseline: z.number().optional(),
    testCasePassWithLayer: z.number().optional(),
    p2pRegressionsBaseline: z.number().int().default(0),
    p2pRegressionsWithLayer: z.number().int().default(0),
    // Violations in the files each arm changed, per check id, summed over PRs.
    violationsByCheck: z.record(z.object({ baseline: z.number().int(), withLayer: z.number().int() })).default({}),
    lintViolationsDelta: z.number(),
    netLinesChangedDelta: z.number(),
    // Mean USD per run over pairs where both costs are known. null = not measurable.
    costPerRunBaseline: z.number().nullable().default(null),
    costPerRunWithLayer: z.number().nullable().default(null),
    costPerRunDelta: z.number().nullable(),
    // PRs dropped because the harness (not the agent) failed, and how many of those failed in one arm only.
    excludedPrs: z.number().int().default(0),
    excludedBaselineOnly: z.number().int().default(0),
    excludedWithLayerOnly: z.number().int().default(0),
    unknownCostRuns: z.number().int().default(0),
    timedOutRuns: z.number().int().default(0),
    hookInducedTimeouts: z.number().int().default(0),
    hookCalls: z.number().int().default(0),
    hookMaxMs: z.number().default(0),
    lessonCoverageRate: z.number(),
    staleLessonsPruned: z.number().int(),
  }),
  // Each gate sub-criterion on its own; gateStatus is PASS only when all of them hold.
  gate: z
    .object({
      ciLowerBoundAboveZero: z.boolean(),
      costDeltaWithinLimit: z.boolean(),
      noHookInducedTimeouts: z.boolean(),
      enoughPrs: z.boolean(),
      noOneSidedExclusions: z.boolean().default(true),
    })
    .optional(),
  gateStatus: z.enum(["PASS", "FAIL", "INSUFFICIENT_DATA"]),
  detailFile: z.string().optional(),
});
export type ReplayRunRecord = z.infer<typeof ReplayRunRecordSchema>;

export const ScorecardSchema = z.object({
  repo: z.string(),
  runs: z.array(ReplayRunRecordSchema).default([]),
});
export type Scorecard = z.infer<typeof ScorecardSchema>;

export function estimateTokens(text: string): number {
  return Math.ceil(text.trim().length / 4);
}
