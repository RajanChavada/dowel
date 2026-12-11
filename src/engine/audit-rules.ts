/**
 * Rule extraction for `dowel audit`: negative imperatives in instruction-file prose, anchored on a backticked name,
 * compiled to the declarative check each one states.
 */

/** A block of prose; `text` keeps its hard-wrapped lines joined by "\n", so line numbers can be recovered. */
export interface Paragraph {
  line: number;
  text: string;
}

export interface Doc {
  file: string;
  paragraphs: Paragraph[];
  everyTurn: boolean;
  /** A Cursor rule attached only to files matching its globs: none of its rules is a whole-tree ban. */
  scoped: boolean;
}

export type Verb = "import" | "call" | "use";

export interface RuleMatch {
  doc: Doc;
  line: number;
  sentence: string;
  verb: Verb;
  span: string;
}

export interface Language {
  name: string;
  extensions: string[];
  exclude: string[];
}

export const LANGUAGES: Language[] = [
  { name: "js", extensions: ["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"], exclude: ["**/*.test.*", "**/*.spec.*", "**/__tests__/**", "**/dist/**"] },
  { name: "py", extensions: ["py"], exclude: ["**/test_*.py", "**/*_test.py", "**/tests/**"] },
  ...["rs", "go", "rb", "java", "kt", "swift"].map((ext) => ({ name: ext, extensions: [ext], exclude: ["**/tests/**", "**/*_test.*"] })),
];

export const CODE_SPAN = /(?<!`)(`+)(?!`)([\s\S]+?)(?<!`)\1(?!`)/g;

const NEGATION = String.raw`(?:never|don['’]t|do\s+not|avoid|forbid(?:den)?|ban(?:ned)?)`;
const GAP = String.raw`(?:\s+[A-Za-z'’-]+){0,3}?`;
const SPAN_REF = String.raw`\s+\u0000(\d+)\u0000`;
// Only an adverb may stand between the negation and "import": "Don't hide imports from ..." bans hiding, not importing.
const ADVERB = String.raw`(?:\s+(?:ever|also|statically|dynamically|explicitly|manually|accidentally))?`;
const IMPORT_RULE = new RegExp(String.raw`\b(?:${NEGATION}${ADVERB}\s+import(?:s|ing)?|no\s+import(?:s|ing)?)\b(${GAP})${SPAN_REF}(.*)$`, "i");
// "`webpackIgnore` comments": the span names a comment or flag that marks imports, not a module.
const MARKER_NOUN = /^\s*(?:magic\s+)?(?:comments?|pragmas?|directives?|flags?|headers?|annotations?|attributes?)\b/i;
const CALL_RULE = new RegExp(String.raw`\b${NEGATION}${GAP}\s+(call|calling|invoke|invoking|use|using)\b(${GAP})${SPAN_REF}(.*)$`, "i");
const BARE_RULE = new RegExp(String.raw`\b(?:${NEGATION}|no)${SPAN_REF}(.*)$`, "i");
// A rule with an exception or a place qualifier is not a blanket ban, so a whole-tree check would misstate it.
const CONDITIONAL = /\b(?:unless|except|other than|outside of|directly|without|only (?:when|if|in))\b/i;
// An exception in a later sentence of the item ("Fix the types, or comment why the cast is needed") still allows the
// banned code, and an AST check cannot tell whether a comment justifies it.
const ITEM_EXCEPTION = /\b(?:unless|except\s+(?:when|if|in|for)|only\s+(?:if|when)|without\s+(?:an?\s+)?(?:explanatory\s+|brief\s+)?comments?|comment(?:ing)?\s+why)\b/i;
const SCOPED_TAIL = /^\s*(?:in|inside|within|outside|for|when|while|if|on|during|at|from|before|after)\b/i;
const SCOPED_LEAD = /^\W*(?:in|inside|within|outside|for|when|while|if|on|during|under)\b|\b(?:in|inside|within|outside|under)\b/i;
// "Functions that never call `x`" describes code, and "Components should never call `x`" bans it in components only.
const RELATIVE_CLAUSE = /\b(?:that|which|who|whose)\s+(?:[A-Za-z'’]+\s+)?$/i;
const SUBJECT_LEAD = /\b(?!(?:you|we|agents?|i)\b)[A-Za-z]+\s+(?:must|should|shall|will|can|may|might|would|could)\s+$/i;
// A section about tests, tooling or one part of the stack scopes its rules; level-1 headings are usually the title.
const SCOPED_HEADING = /\b(?:tests?|testing|specs?|e2e|fixtures?|mock(?:s|ing)?|ci|workflows?|pipelines?|deploy\w*|releas\w*|git|commits?|pull requests?|prs?|docs?|documentation|migrations?|scripts?|turbo|docker|infra\w*|frontend|backend|ui|tui|server|client|api|database|db|persistence|mobile|web|themes?|css|bundl\w*|runtimes?|i18n|locali[sz]ation|telemetry|analytics)\b/i;
// "Don't use names such as `find`": the span is an example of the object, not the thing banned.
const EXAMPLE_GAP = /\b(?:such|like|names?|named|called|including|words?|terms?|patterns?)\b/i;

const IDENTIFIER_CHAIN = /^\.?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(\((?:\.\.\.|[\w$, ]*)\))?$/;
const JS_MODULE = /^(?:@[\w.-]*\/)?[\w.-]+(?:\/[\w.@-]+)*$/;
const PY_MODULE = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;
// Language keywords and shell tools: a ban on these is not a ban on a function.
const NOT_A_CALLEE = new Set([
  ...["new", "delete", "this", "typeof", "instanceof", "void", "return", "await", "async", "yield", "let", "const", "var", "function", "class"],
  ...["null", "undefined", "true", "false", "default", "export", "import", "as", "in", "of", "if", "else", "for", "while", "switch", "try", "catch", "throw"],
  ...["npm", "npx", "pnpm", "yarn", "bun", "node", "git", "docker", "pip", "uv", "poetry", "cargo", "make", "sudo", "curl", "brew", "python"],
]);
// "including in tests": the rule covers tests too, so only build output stays out of its scope.
const TESTS_INCLUDED = /\bin\s+tests?\b/i;
// Browser and Node globals no other scanned language has, so a rule naming one is about the repo's JS.
const JS_GLOBALS = new Set(["console", "window", "document", "process", "globalThis", "localStorage", "sessionStorage", "navigator", "Buffer"]);
// TypeScript constructs that are not calls; a word regex for `any` would match prose in every comment.
const TS_KEYWORD_RULES = new Map<string, Omit<RuleDraft, "id">>([
  ["any", { rule: { type: "ast_forbid_node", kind: "AnyKeyword", textPattern: "^any$" }, needle: "any", prefilter: /\bany\b/ }],
  ["as any", { rule: { type: "ast_forbid_node", kind: "AsExpression", textPattern: String.raw`\bas\s+any$` }, needle: "any", prefilter: /\bas\s+any\b/ }],
  ["enum", { rule: { type: "ast_forbid_node", kind: "EnumDeclaration", textPattern: String.raw`\benum\b` }, needle: "enum", prefilter: /\benum\b/ }],
  ["@ts-ignore", { rule: { type: "regex_forbid", pattern: String.raw`@ts-ignore\b` }, needle: "@ts-ignore", prefilter: /@ts-ignore\b/ }],
  ["@ts-nocheck", { rule: { type: "regex_forbid", pattern: String.raw`@ts-nocheck\b` }, needle: "@ts-nocheck", prefilter: /@ts-nocheck\b/ }],
  ["eslint-disable", { rule: { type: "regex_forbid", pattern: "eslint-disable" }, needle: "eslint-disable", prefilter: /eslint-disable/ }],
]);

export const newlinesBefore = (text: string, offset: number): number => text.slice(0, offset).split("\n").length - 1;

/** Text without its list marker, checkbox, bold markers or hard wraps. */
export function ruleText(text: string): string {
  return text
    .trim()
    .replace(/^(?:>\s*)*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ");
}

interface ClauseHit {
  verb: Verb;
  at: number;
  gap: string;
  index: number;
  tail: string;
}

/** `sentence` has its code spans replaced by `\0<index>\0`; `tail` is the text after the matched span. */
function clauseHit(sentence: string, spans: string[]): ClauseHit | null {
  const imp = IMPORT_RULE.exec(sentence);
  // the verb governs the span directly ("import `x`", "import anything from `x`"), and the span is not a marker
  if (imp && (imp[1].trim() === "" || /\bfrom$/i.test(imp[1])) && !MARKER_NOUN.test(imp[3])) {
    const from = /^\s*from\s+\u0000(\d+)\u0000(.*)$/i.exec(imp[3]);
    return { verb: "import", at: imp.index, gap: imp[1], index: Number(from ? from[1] : imp[2]), tail: from ? from[2] : imp[3] };
  }
  const call = CALL_RULE.exec(sentence);
  if (call) {
    const verb = /^(?:call|calling|invoke|invoking)$/i.test(call[1]) ? "call" : "use";
    return { verb, at: call.index, gap: call[2], index: Number(call[3]), tail: call[4] };
  }
  const bare = BARE_RULE.exec(sentence);
  if (bare && TS_KEYWORD_RULES.has(spans[Number(bare[1])])) return { verb: "use", at: bare.index, gap: "", index: Number(bare[1]), tail: bare[2] };
  return null;
}

/**
 * Negative imperatives anchored on a backticked name that apply to the whole tree, one per sentence. A qualifier
 * anywhere in the sentence ("— unless it is cached") disqualifies it, so sentences are not split into clauses, and an
 * exception anywhere in the paragraph or list item disqualifies all of its sentences.
 */
export function ruleMatches(doc: Doc): RuleMatch[] {
  const matches: RuleMatch[] = [];
  const headings: Array<{ level: number; text: string }> = [];
  for (const para of doc.paragraphs) {
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(para.text);
    if (heading) {
      while (headings.length > 0 && headings[headings.length - 1].level >= heading[1].length) headings.pop();
      headings.push({ level: heading[1].length, text: heading[2] });
      continue;
    }
    if (headings.some((h) => h.level > 1 && SCOPED_HEADING.test(h.text))) continue;
    const spans: Array<{ raw: string; body: string; offset: number }> = [];
    const masked = para.text
      .replace(CODE_SPAN, (raw: string, _ticks: string, body: string, offset: number) => `\u0000${spans.push({ raw, body: body.replace(/\s+/g, " ").trim(), offset }) - 1}\u0000`)
      .replace(/\*\*|__/g, "")
      .replace(/\n/g, " ");
    if (ITEM_EXCEPTION.test(masked)) continue;
    const bodies = spans.map((s) => s.body);
    for (const sentence of masked.split(/(?<=[.!?])\s+/)) {
      if (CONDITIONAL.test(sentence)) continue;
      const hit = clauseHit(sentence, bodies);
      if (!hit || SCOPED_TAIL.test(hit.tail) || EXAMPLE_GAP.test(hit.gap)) continue;
      const lead = sentence.slice(0, hit.at);
      if (SCOPED_LEAD.test(lead) || RELATIVE_CLAUSE.test(lead) || SUBJECT_LEAD.test(lead)) continue;
      const span = spans[hit.index];
      matches.push({
        doc,
        line: para.line + newlinesBefore(para.text, span.offset),
        sentence: ruleText(sentence.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => spans[Number(i)].raw)),
        verb: hit.verb,
        span: span.body,
      });
    }
  }
  return matches;
}

/** The languages of `files`, most files first. */
export function languagesByCount(files: string[]): Language[] {
  const counts = new Map<Language, number>();
  for (const f of files) {
    const ext = f.slice(f.lastIndexOf(".") + 1).toLowerCase();
    const lang = LANGUAGES.find((l) => l.extensions.includes(ext));
    if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([lang]) => lang);
}

/** The repo's main language, except that TypeScript constructs, npm-style modules and JS globals always mean its JS. */
export function candidateLanguage(verb: Verb, span: string, langs: Language[]): Language | null {
  const jsOnly = verb === "import" ? /[@/-]/.test(span) : TS_KEYWORD_RULES.has(span) || JS_GLOBALS.has(span.replace(/^\./, "").split(/[.(]/)[0]);
  return jsOnly ? (langs.find((l) => l.name === "js") ?? null) : langs[0];
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * A rule a negative imperative compiles to. Every violating file contains `needle` and matches `prefilter`, so files
 * that fail either are never parsed.
 */
export interface RuleDraft {
  id: string;
  rule: Record<string, string>;
  needle: string;
  prefilter: RegExp;
}

export function draftRule(verb: Verb, span: string, lang: Language): RuleDraft | null {
  const keyword = lang.name === "js" && verb !== "import" ? TS_KEYWORD_RULES.get(span) : undefined;
  if (keyword) return { id: `no-${slug(span)}`, ...keyword };
  if (verb === "import") {
    if (lang.name === "js" && JS_MODULE.test(span) && !span.startsWith(".")) {
      const mod = `${/^[\w-]+$/.test(span) ? "(?:node:)?" : ""}${escapeRegex(span)}`;
      const rule = { type: "ast_forbid_import", modulePattern: `^${mod}(?:/|$)` };
      return { id: `no-import-${slug(span)}`, rule, needle: span, prefilter: new RegExp(`["']${mod}(?:/|["'])`) };
    }
    if (lang.name === "py" && PY_MODULE.test(span)) {
      const mod = escapeRegex(span);
      const pattern = String.raw`^\s*(?:from\s+${mod}(?:\.[\w.]+)?\s+import\b|import\s+${mod}\b)`;
      return { id: `no-import-${slug(span)}`, rule: { type: "regex_forbid", pattern, flags: "gm" }, needle: span, prefilter: new RegExp(pattern, "m") };
    }
    return null;
  }
  const m = IDENTIFIER_CHAIN.exec(span);
  if (!m || m[1].length < 2 || NOT_A_CALLEE.has(m[1]) || !slug(m[1])) return null;
  const callee = m[1];
  const id = `no-${slug(callee)}`;
  // `$` is an identifier character, so `\b` would not bound `$timeout`.
  const name = String.raw`(?<![\w$])${escapeRegex(callee)}`;
  // "use `process.env`" does not say it is called; only parens or the verb "call" do.
  const called = verb === "call" || m[2] !== undefined;
  // A bare lowercase word (`build`) or a member of an object that is no JS global (`theme.hue`) names a command or a
  // value as often as code, so a whole-tree regex for it would flag prose, strings and unrelated names.
  if (!called && /^[a-z]+$/.test(callee) && !JS_GLOBALS.has(callee)) return null;
  if (!called && lang.name === "js" && callee.includes(".") && !JS_GLOBALS.has(callee.slice(0, callee.indexOf(".")))) return null;
  if (called && lang.name === "js") {
    // A call's callee is followed by its arguments, type arguments or `?.`, possibly after a comment.
    const prefilter = new RegExp(String.raw`${name}(?![\w$])\s*(?:[(<?]|/[*/])`);
    return { id, rule: { type: "ast_forbid_call", callee }, needle: callee, prefilter };
  }
  const pattern = called ? String.raw`${name}\s*\(` : String.raw`${name}(?![\w$])`;
  return { id, rule: { type: "regex_forbid", pattern }, needle: callee, prefilter: new RegExp(pattern) };
}

/** The candidate's exclude list: the language's, less its test globs when the rule says it covers tests too. */
export function candidateExclude(lang: Language, sentence: string): string[] {
  return TESTS_INCLUDED.test(sentence) ? lang.exclude.filter((x) => !/test|spec/.test(x)) : lang.exclude;
}
