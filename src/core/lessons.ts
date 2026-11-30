import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import {
  Lesson,
  LessonFrontmatter,
  LessonFrontmatterSchema,
  estimateTokens,
} from "./schemas.js";
import { getContextDir } from "./config.js";

export function getLessonsDir(repoRoot: string): string {
  return path.join(getContextDir(repoRoot), "lessons");
}

export function getAlwaysPath(repoRoot: string): string {
  return path.join(getContextDir(repoRoot), "always.md");
}

export function parseLessonMarkdown(raw: string, filePath: string): Lesson {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    throw new Error(`Lesson file missing YAML frontmatter: ${filePath}`);
  }
  const frontmatterRaw = YAML.parse(match[1]);
  const frontmatter = LessonFrontmatterSchema.parse(frontmatterRaw);
  const body = match[2].trim();

  const extractSection = (heading: string): string => {
    const regex = new RegExp(`^##\\s+${heading}\\s*\\r?\\n([\\s\\S]*?)(?=^##\\s+|(?![\\s\\S]))`, "im");
    const m = body.match(regex);
    return m ? m[1].trim() : "";
  };

  const rule = extractSection("Rule") || body.split(/\r?\n/)[0] || "";
  const why = extractSection("Why") || "";
  const exemplar = extractSection("Exemplar") || undefined;
  const verbatimRaw = extractSection("Verbatim Evidence");
  const verbatimEvidence = verbatimRaw
    ? verbatimRaw
        .split(/\r?\n/)
        .map((l) => l.replace(/^-\s*/, "").trim())
        .filter(Boolean)
    : undefined;

  return {
    ...frontmatter,
    filePath,
    rule,
    why,
    exemplar,
    verbatimEvidence,
    rawBody: body,
    estimatedTokens: estimateTokens(body),
  };
}

export function serializeLessonMarkdown(
  frontmatter: LessonFrontmatter,
  sections: { rule: string; why: string; exemplar?: string; verbatimEvidence?: string[] },
): string {
  const validated = LessonFrontmatterSchema.parse(frontmatter);
  const fmYaml = YAML.stringify(validated).trim();
  const parts = [
    "---",
    fmYaml,
    "---",
    "",
    "## Rule",
    sections.rule.trim(),
    "",
    "## Why",
    sections.why.trim(),
  ];
  if (sections.exemplar?.trim()) {
    parts.push("", "## Exemplar", sections.exemplar.trim());
  }
  const verbatim = (sections.verbatimEvidence ?? []).map((v) => v.trim()).filter(Boolean);
  if (verbatim.length > 0) {
    parts.push("", "## Verbatim Evidence", ...verbatim.map((v) => `- ${v}`));
  }
  parts.push("");
  return parts.join("\n");
}

export function loadAllLessons(repoRoot: string): Lesson[] {
  const dir = getLessonsDir(repoRoot);
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  const lessons: Lesson[] = [];
  for (const file of files) {
    const full = path.join(dir, file);
    const raw = fs.readFileSync(full, "utf8");
    lessons.push(parseLessonMarkdown(raw, full));
  }
  return lessons;
}

export function writeLesson(
  repoRoot: string,
  frontmatter: LessonFrontmatter,
  sections: { rule: string; why: string; exemplar?: string; verbatimEvidence?: string[] },
): Lesson {
  const dir = getLessonsDir(repoRoot);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${frontmatter.id}.md`);
  const content = serializeLessonMarkdown(frontmatter, sections);
  fs.writeFileSync(filePath, content, "utf8");
  return parseLessonMarkdown(content, filePath);
}

export function isLessonExpired(lesson: Lesson, now: Date = new Date()): boolean {
  if (lesson.status === "expired") return true;
  const exp = Date.parse(lesson.expires);
  if (Number.isNaN(exp)) return false;
  return exp < now.getTime();
}
