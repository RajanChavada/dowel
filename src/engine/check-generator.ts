import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { DeclarativeCheck, DeclarativeCheckSchema, Lesson } from "../core/schemas.js";
import { getContextDir } from "../core/config.js";
import { writeLesson } from "../core/lessons.js";
import { LlmProvider } from "../llm/provider.js";

export function getChecksDir(repoRoot: string): string {
  return path.join(getContextDir(repoRoot), "checks");
}

export function loadAllChecks(repoRoot: string): DeclarativeCheck[] {
  const dir = getChecksDir(repoRoot);
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".check.yaml") || f.endsWith(".check.yml") || f.endsWith(".check.json"))
    .sort();
  const checks: DeclarativeCheck[] = [];
  for (const f of files) {
    const raw = fs.readFileSync(path.join(dir, f), "utf8");
    const parsed = f.endsWith(".json") ? JSON.parse(raw) : YAML.parse(raw);
    checks.push(DeclarativeCheckSchema.parse(parsed));
  }
  return checks;
}

export function writeDeclarativeCheck(repoRoot: string, check: DeclarativeCheck): string {
  const validated = DeclarativeCheckSchema.parse(check);
  const dir = getChecksDir(repoRoot);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${validated.id}.check.yaml`);
  fs.writeFileSync(filePath, YAML.stringify(validated), "utf8");
  return filePath;
}

/**
 * Compiles a recurring lesson into a deterministic DeclarativeCheck.
 * Uses LLM if available, or heuristic pattern synthesis for common call/import/test lessons.
 */
export async function generateCheckFromLesson(
  lesson: Lesson,
  llm?: LlmProvider,
): Promise<DeclarativeCheck | null> {
  if (llm?.isAvailable) {
    const prompt = [
      "Convert this recurring repository lesson into a deterministic executable check.",
      "Choose rule.type from: ast_forbid_call | ast_forbid_import | ast_forbid_instanceof | ast_forbid_node | regex_forbid | paired_test_require.",
      "Prefer AST rules. ast_forbid_node takes { kind: <ts.SyntaxKind name>, textPattern: <anchored regex on the node text> }.",
      "Return ONLY JSON matching the DeclarativeCheck schema:",
      "{ id, lessonId, scope, exclude, severity, description, sourceRef, rule }",
      "Lesson:",
      JSON.stringify({
        id: lesson.id,
        kind: lesson.kind,
        scope: lesson.scope,
        rule: lesson.rule,
        why: lesson.why,
        exemplar: lesson.exemplar,
      }),
    ].join("\n\n");
    const res = await llm.completeJson(prompt, DeclarativeCheckSchema);
    return res.data;
  }

  // Deterministic heuristic compiler for zero-LLM mode
  const combined = `${lesson.rule} ${lesson.why}`;
  const callMatch = combined.match(/(?:never|forbid|don'?t)\s+(?:call|use)\s+`?([a-zA-Z0-9_$.]+)\(\)`?/i);
  if (callMatch) {
    const callee = callMatch[1];
    return DeclarativeCheckSchema.parse({
      id: `no-${callee.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      lessonId: lesson.id,
      scope: lesson.scope,
      severity: "error",
      description: lesson.rule,
      sourceRef: lesson.sources[0]?.ref,
      rule: {
        type: "ast_forbid_call",
        callee,
        message: lesson.rule,
        fixHint: lesson.exemplar ? `Follow exemplar: ${lesson.exemplar}` : undefined,
      },
    });
  }

  const importMatch = combined.match(/(?:never|forbid|don'?t)\s+import\s+`?([a-zA-Z0-9@_./-]+)`?/i);
  if (importMatch) {
    const mod = importMatch[1];
    return DeclarativeCheckSchema.parse({
      id: `no-import-${mod.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      lessonId: lesson.id,
      scope: lesson.scope,
      severity: "error",
      description: lesson.rule,
      sourceRef: lesson.sources[0]?.ref,
      rule: {
        type: "ast_forbid_import",
        modulePattern: mod,
        message: lesson.rule,
      },
    });
  }

  if (lesson.kind === "add_z" && /empty[- ]?(?:list|array|collection)/i.test(combined)) {
    return DeclarativeCheckSchema.parse({
      id: `require-${lesson.id}`,
      lessonId: lesson.id,
      scope: lesson.scope,
      severity: "error",
      description: lesson.rule,
      sourceRef: lesson.sources[0]?.ref,
      rule: {
        type: "paired_test_require",
        testFileSuffix: ".test.ts",
        requiredPatternInTest: "\\[\\s*\\]",
        message: lesson.rule,
        fixHint: lesson.exemplar ? `Copy test fixture pattern from ${lesson.exemplar}` : undefined,
      },
    });
  }

  return null;
}

export function markLessonPromoted(repoRoot: string, lesson: Lesson, checkRelPath: string): Lesson {
  return writeLesson(
    repoRoot,
    {
      id: lesson.id,
      kind: lesson.kind,
      scope: lesson.scope,
      recurrence: lesson.recurrence,
      status: "promoted",
      enforced_by: checkRelPath,
      sources: lesson.sources,
      created: lesson.created,
      expires: lesson.expires,
    },
    { rule: lesson.rule, why: lesson.why, exemplar: lesson.exemplar, verbatimEvidence: lesson.verbatimEvidence },
  );
}
