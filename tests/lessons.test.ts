import { describe, it, expect } from "vitest";
import { parseLessonMarkdown, serializeLessonMarkdown } from "../src/core/lessons.js";
import { LessonFrontmatter } from "../src/core/schemas.js";

const frontmatter: LessonFrontmatter = {
  id: "body-cancel",
  kind: "less_of_y",
  scope: ["source/core/*.ts"],
  recurrence: 2,
  status: "active",
  sources: [{ type: "commit", ref: "abc1234", date: "2025-01-01" }],
  created: "2025-02-01",
  expires: "2026-02-01",
};

const lesson = (body: string) =>
  parseLessonMarkdown(serializeLessonMarkdown(frontmatter, { rule: "placeholder", why: "placeholder" }).replace(/## Rule[\s\S]*$/, body), "body-cancel.md");

describe("lesson markdown sections", () => {
  it("keeps every line of a multi-line section and stops at the next section", () => {
    const parsed = lesson(
      [
        "## Rule",
        "Never await a stream cancel.",
        "",
        "- cancel clones fire-and-forget",
        "- cancel the retry clone too",
        "",
        "### Exceptions",
        "None.",
        "",
        "## Why",
        "A tee'd stream never settles.",
        "It was fixed twice.",
        "",
        "## Exemplar",
        "source/core/Ky.ts",
        "source/utils/body.ts",
      ].join("\n"),
    );

    expect(parsed.rule).toBe(
      "Never await a stream cancel.\n\n- cancel clones fire-and-forget\n- cancel the retry clone too\n\n### Exceptions\nNone.",
    );
    expect(parsed.why).toBe("A tee'd stream never settles.\nIt was fixed twice.");
    expect(parsed.exemplar).toBe("source/core/Ky.ts\nsource/utils/body.ts");
  });

  it("finds sections in any order and with Windows line endings", () => {
    const parsed = lesson("## Why\r\nw1\r\nw2\r\n\r\n## Rule\r\nr1\r\nr2\r\n");
    expect(parsed.rule.split(/\r?\n/)).toEqual(["r1", "r2"]);
    expect(parsed.why.split(/\r?\n/)).toEqual(["w1", "w2"]);
    expect(parsed.exemplar).toBeUndefined();
  });

  it("round-trips multi-line sections through serialize and parse", () => {
    const sections = { rule: "line one\nline two", why: "because\n\nreally", exemplar: "a.ts\nb.ts" };
    const parsed = parseLessonMarkdown(serializeLessonMarkdown(frontmatter, sections), "body-cancel.md");
    expect({ rule: parsed.rule, why: parsed.why, exemplar: parsed.exemplar }).toEqual(sections);
  });
});
