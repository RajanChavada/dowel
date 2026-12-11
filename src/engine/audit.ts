import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import { DeclarativeCheck, DeclarativeCheckSchema, estimateTokens } from "../core/schemas.js";
import { Draft, inSkippedDir, measureHeadDebt } from "./audit-head-debt.js";
import {
  candidateExclude,
  candidateLanguage,
  CODE_SPAN,
  Doc,
  draftRule,
  LANGUAGES,
  languagesByCount,
  newlinesBefore,
  Paragraph,
  ruleMatches,
  ruleText,
} from "./audit-rules.js";
import { getChecksDir, loadAllChecks, writeDeclarativeCheck } from "./check-generator.js";
import { listAllFiles } from "./check-runner.js";

export type CandidateStatus = "written" | "ready" | "exists" | "violated" | "unmeasured";

interface FindingBase {
  file: string;
  line: number;
  text: string;
}

export interface EnforceableFinding extends FindingBase {
  kind: "enforceable";
  candidate: DeclarativeCheck;
  // 0 when no file at HEAD violates the candidate; otherwise the scan stops at the first violating file, so this counts
  // that file only. Unset when an AST rule cannot load typescript. Only candidates with headDebt 0 are ever written.
  headDebt?: number;
  firstViolation?: string; // file:line
  status: CandidateStatus;
}

export type AuditFinding = (FindingBase & { kind: "broken_path" | "missing_script" | "duplicate_rule" | "dead_check" }) | EnforceableFinding;

export interface AuditReport {
  files: Array<{ file: string; bytes: number; estTokens: number; everyTurn: boolean }>;
  totalTokens: number; // of the files loaded on every turn
  findings: AuditFinding[];
  written?: string[];
}

interface RepoFiles {
  files: string[];
  git: boolean;
}

const PATH_EXTENSIONS = new Set([
  ...LANGUAGES.flatMap((l) => l.extensions),
  ...["c", "h", "cpp", "hpp", "cs", "php", "md", "mdx", "mdc", "json", "jsonc", "yaml", "yml", "toml", "sql", "sh"],
  ...["css", "scss", "html", "vue", "svelte", "astro", "prisma", "graphql", "proto", "txt", "lock", "xml", "ini", "cfg"],
]);

const LINE_REF = /(?::\d+){1,2}$|#L\d+(?:-L?\d+)?$|#[\w.-]*$/;
const NOT_A_PATH = /[\s*?<>{}$|;&=,'"!^\\%~:@#`]/;
// Product names (`Node.js`, `Next.js`) that only look like files.
const PRODUCT_JS = /^(?:[A-Z][A-Za-z0-9]*|node|next|nuxt|vue|react|express|three|d3|chart|nest|deno)\.js$/;
// `path/to/file.ts`, `foo/bar.ts`, `your-module.ts`: an illustration, not a reference.
const PLACEHOLDER = /(?:^|\/)path\/to\/|(?:^|[/_.-])(?:foo|bar|baz|qux|xxx|example|your|my|some)(?:[/_.-]|$)/i;
// `MyService.ts`, `skill-name/SKILL.md`, `kebab-case.ts`: a naming pattern, not a file.
const PATTERN_NAME = /(?:^|\/)My[A-Z]|(?:^|[/_.-])[a-z]+-name(?:[/_.-]|$)|(?:^|[/_.-])(?:kebab-case|snake_case|camelCase|PascalCase|SCREAMING_SNAKE_CASE)(?:[/_.-]|$)/;
// A one-segment name is a reference only when anchored (`./x.ts`) or a file a repo root is expected to have.
const ROOT_FILE = /^(?:\.[\w-]+(?:\.[\w-]+)*\.(?:jsonc?|ya?ml|toml|[cm]?[jt]s)|[\w.-]+\.config\.[cm]?[jt]s|tsconfig(?:\.[\w-]+)*\.json|package\.json|Cargo\.toml|pyproject\.toml|go\.mod|[A-Z][A-Z0-9_-]*\.mdx?)$/;
// "Do not create files like `src/x.ts`", "prefixes such as `feat/`": a forbidden or sample path, not a reference.
const ILLUSTRATIVE = /\b(?:never|don['’]t|do\s+not|avoid|such\s+as|for\s+(?:example|instance)|e\.g\.)/i;
// "the repo has no `CLAUDE.md`", "`old.ts` was removed": prose that already says the path is absent.
const ABSENT_BEFORE = /\b(?:no|not|without|instead\s+of|rather\s+than|formerly|previously|renamed\s+from|replac(?:es|ed|ing)|removed|deleted)\s+(?:(?:a|an|the|any|its|their)\s+)?`*$/i;
const ABSENT_AFTER = /^`*\s*(?:(?:does|do|did)\s+not|doesn['’]t|don['’]t|didn['’]t|no\s+longer|(?:is|are|was|were|has\s+been|have\s+been|gets?|will\s+be)\s+(?:removed|deleted|gone|renamed|generated|created|written))\b/i;
// "`serve` is the only writer of `state.json`": a bare name a program writes at run time, often outside the repo.
const ARTIFACT = /\b(?:writ(?:e|es|ing|ten|ers?)|creat(?:e|es|ed|ing)|generat(?:e|es|ed|ing)|outputs?|emit(?:s|ted)?|produc(?:e|es|ed)|stor(?:e|es|ed)|sav(?:e|es|ed)|downloads?|cach(?:e|es|ed))\b/i;

const RUN_SCRIPT = /\b(npm|pnpm|yarn|bun)\s+run\s+([A-Za-z0-9][\w:.\-/]*)/g;
// Placeholders, prose words after "npm run", and npm's built-in `env`.
const NOT_A_SCRIPT = new Set(["script", "scripts", "name", "command", "cmd", "foo", "bar", "to", "the", "a", "an", "and", "or", "it", "this", "that", "your", "any", "all", "with", "in", "on", "for", "env"]);

/**
 * Audits the agent instruction files of `repoRoot` with zero LLM calls: backticked paths that do not exist, `run`
 * commands with no package.json script, rules repeated across files, and negative imperatives that can become checks.
 * Also flags checks in .context/checks/ that never run. With `write`, only candidates with zero violations at HEAD
 * and a new id land in .context/checks/, as warnings that observe before anyone promotes them to errors.
 */
export async function auditRepo(repoRoot: string, options: { write?: boolean } = {}): Promise<AuditReport> {
  const root = path.resolve(repoRoot);
  let listed: RepoFiles | undefined;
  const repo = (): RepoFiles => (listed ??= listFiles(root));
  let byName: Map<string, string[]> | undefined;
  const filesByName = (): Map<string, string[]> => (byName ??= indexByName(repo().files));

  const read = instructionFiles(root).map((file) => readDoc(root, file));
  const docs = read.map((r) => r.doc);
  const files = read.map(({ doc, content }) => ({ file: doc.file, bytes: Buffer.byteLength(content), estTokens: estimateTokens(content), everyTurn: doc.everyTurn }));

  const checks = loadChecks(root);
  const findings: AuditFinding[] = [
    ...brokenPaths(root, docs, filesByName),
    ...missingScripts(root, docs, repo),
    ...duplicateRules(docs),
    ...(await enforceableRules(root, docs, repo)),
    ...deadChecks(root, checks, repo),
  ];
  // Check files are not instruction files: their findings follow, in check file order.
  const order = new Map(docs.map((d, i) => [d.file, i]));
  findings.sort((a, b) => (order.get(a.file) ?? docs.length) - (order.get(b.file) ?? docs.length) || a.line - b.line);

  const report: AuditReport = { files, totalTokens: files.reduce((sum, f) => sum + (f.everyTurn ? f.estTokens : 0), 0), findings };
  if (options.write) report.written = [];
  const candidates = findings.filter((f): f is EnforceableFinding => f.kind === "enforceable");
  const existing = candidates.some((f) => f.headDebt === 0) ? existingCheckIds(root, checks) : new Set<string>();
  for (const f of candidates) {
    if (f.headDebt === undefined) f.status = "unmeasured";
    else if (f.headDebt > 0) f.status = "violated";
    else if (existing.has(f.candidate.id)) f.status = "exists";
    else if (!report.written) f.status = "ready";
    else {
      report.written.push(path.relative(root, writeDeclarativeCheck(root, f.candidate)).split(path.sep).join("/"));
      f.status = "written";
    }
  }
  return report;
}

function instructionFiles(root: string): string[] {
  const rulesDir = path.join(root, ".cursor", "rules");
  const cursorRules = fs.existsSync(rulesDir)
    ? fs.readdirSync(rulesDir).filter((f) => f.endsWith(".mdc")).sort().map((f) => `.cursor/rules/${f}`)
    : [];
  const seen = new Set<string>();
  return ["AGENTS.md", "CLAUDE.md", ...cursorRules, ".github/copilot-instructions.md"].filter((rel) => {
    const full = path.join(root, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return false;
    // CLAUDE.md is often a symlink to AGENTS.md: one file, loaded once per host.
    const real = fs.realpathSync(full);
    if (seen.has(real)) return false;
    seen.add(real);
    return true;
  });
}

function readDoc(root: string, file: string): { doc: Doc; content: string } {
  const content = fs.readFileSync(path.join(root, file), "utf8");
  const lines = content.split(/\r?\n/);
  let start = 0;
  let frontmatter = "";
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end > 0) {
      frontmatter = lines.slice(1, end).join("\n");
      start = end + 1;
    }
  }
  // Cursor loads a rule on every turn only with alwaysApply; otherwise when its globs match or the agent asks for it.
  const cursorRule = file.endsWith(".mdc");
  const alwaysApply = /^alwaysApply:\s*true\s*$/m.test(frontmatter);
  const globs = /^globs:[ \t]*(?:[^\s"']|["'][^"'\s]|\n[ \t]*-[ \t]*\S)/m.test(frontmatter);
  return { content, doc: { file, paragraphs: paragraphs(lines, start), everyTurn: !cursorRule || alwaysApply, scoped: cursorRule && !alwaysApply && globs } };
}

const BLOCK_START = /^\s*(?:[-*+]\s|\d+[.)]\s|#|>|\||<|(?:-{3,}|\*{3,}|_{3,}|={3,})\s*$)/;
const ONE_LINE_BLOCK = /^\s*(?:#|\||(?:-{3,}|\*{3,}|_{3,}|={3,})\s*$)/;

/** Prose outside fenced code and HTML comments, one entry per paragraph, list item, heading or table row. */
function paragraphs(lines: string[], start: number): Paragraph[] {
  const out: Paragraph[] = [];
  let fence: string | null = null;
  let inComment = false;
  let open: Paragraph | null = null;
  for (let i = start; i < lines.length; i++) {
    let text = lines[i];
    if (fence) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(text);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      continue;
    }
    if (inComment) {
      const end = text.indexOf("-->");
      if (end === -1) continue;
      inComment = false;
      text = text.slice(end + 3);
    }
    const opener = /^\s*(`{3,}|~{3,})/.exec(text);
    if (opener) {
      fence = opener[1];
      open = null;
      continue;
    }
    text = text.replace(/<!--[\s\S]*?-->/g, "");
    const comment = text.indexOf("<!--");
    if (comment !== -1) {
      inComment = true;
      text = text.slice(0, comment);
    }
    if (!text.trim()) {
      open = null;
      continue;
    }
    if (open && !BLOCK_START.test(text)) {
      open.text += `\n${text}`;
      continue;
    }
    open = { line: i + 1, text };
    out.push(open);
    if (ONE_LINE_BLOCK.test(text)) open = null;
  }
  return out;
}

/**
 * Tracked files when `root` is in a git work tree, as a checkout and CI see them; otherwise every file `dowel check`
 * walks. Head debt is measured on these, so it matches `dowel check` on a clean checkout of HEAD.
 */
function listFiles(root: string): RepoFiles {
  const res = spawnSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  const tracked = res.status === 0 ? res.stdout.split("\0").filter(Boolean) : [];
  return tracked.length > 0 ? { files: tracked, git: true } : { files: listAllFiles(root), git: false };
}

/** Every file and directory of the repo, keyed by its last segment. */
function indexByName(files: string[]): Map<string, string[]> {
  const byName = new Map<string, string[]>();
  const add = (p: string): void => {
    const name = p.slice(p.lastIndexOf("/") + 1);
    const list = byName.get(name);
    if (list) list.push(p);
    else byName.set(name, [p]);
  };
  const dirs = new Set<string>();
  for (const f of files) {
    add(f);
    for (let i = f.indexOf("/"); i !== -1; i = f.indexOf("/", i + 1)) {
      const dir = f.slice(0, i);
      if (!dirs.has(dir)) {
        dirs.add(dir);
        add(dir);
      }
    }
  }
  return byName;
}

/**
 * The path a backticked span names, or null for commands, packages, URLs, globs, flags, placeholders and regexes.
 * `strong` is a file extension or a trailing slash; a bare `a/b` could be a git ref or a package subpath.
 */
function pathFromSpan(span: string): { rel: string; strong: boolean; bare: boolean; anchored: boolean } | null {
  const rel = span.replace(LINE_REF, "").replace(/^\.\//, "");
  if (!rel || NOT_A_PATH.test(rel) || rel.startsWith("-") || rel.startsWith("/")) return null;
  const segments = rel.replace(/\/$/, "").split("/");
  // `...` elides the rest of a path, as in `packages/astro/src/...`
  if (segments.some((s) => s === "" || s === "." || /^\.{3,}$/.test(s) || (/[()]/.test(s) && !/^\([\w-]+\)$/.test(s)))) return null;
  if (segments.length > 1 && /^[^.]+\.[^.]/.test(segments[0])) return null; // a domain, as in github.com/org/repo
  const name = segments[segments.length - 1];
  const ext = path.extname(name).slice(1).toLowerCase();
  const hasExtension = PATH_EXTENSIONS.has(ext) && name.length > ext.length + 1 && !PRODUCT_JS.test(name);
  if (segments.length === 1 && !rel.endsWith("/") && !hasExtension) return null;
  return { rel, strong: hasExtension || rel.endsWith("/"), bare: segments.length === 1, anchored: span.startsWith("./") };
}

/** The start of the sentence of `text` that reaches `start`. */
const sentenceHead = (text: string, start: number): string => text.slice(0, start).split(/(?<=[.!?])\s+/).pop() ?? "";

/** The sentence of `text` around [start, end), for prose that qualifies a span. */
function sentenceAround(text: string, start: number, end: number): string {
  const tail = text.slice(end).split(/(?<=[.!?])\s+/)[0] ?? "";
  return `${sentenceHead(text, start)}${text.slice(start, end)}${tail}`;
}

function describedAsAbsent(text: string, start: number, end: number): boolean {
  return ABSENT_BEFORE.test(text.slice(0, start)) || ABSENT_AFTER.test(text.slice(end));
}

function brokenPaths(root: string, docs: Doc[], filesByName: () => Map<string, string[]>): AuditFinding[] {
  const broken: Array<{ finding: AuditFinding; repoRel: string }> = [];
  for (const doc of docs) {
    const bases = [...new Set([root, path.join(root, path.dirname(doc.file))])];
    for (const para of doc.paragraphs) {
      for (const m of para.text.matchAll(CODE_SPAN)) {
        const span = m[2].trim();
        const ref = pathFromSpan(span);
        if (!ref) continue;
        const resolved = bases.map((b) => path.resolve(b, ref.rel));
        // Outside the repo (`../sibling`): nothing to check it against.
        if (resolved.some((p) => p !== root && !p.startsWith(root + path.sep))) continue;
        if (resolved.some((p) => fs.existsSync(p))) continue;
        const target = ref.rel.replace(/\/$/, "");
        // a TypeScript ESM import names the `.js` its `.ts` source compiles to
        const names = [...new Set([target, target.replace(/\.([cm]?)js(x?)$/, ".$1ts$2")])];
        const known = (name: string): string[] => filesByName().get(path.posix.basename(name)) ?? [];
        if (!target.includes("/")) {
          if (!ref.anchored && !ROOT_FILE.test(target)) continue;
          if (names.some((n) => known(n).length > 0)) continue;
        } else {
          // A path written relative to a package of a monorepo, as in `src/index.ts` for packages/core/src/index.ts.
          if (names.some((n) => known(n).some((p) => p === n || p.endsWith(`/${n}`)))) continue;
          if (!ref.strong && !bases.some((b) => fs.existsSync(path.join(b, target.split("/")[0])))) continue;
        }
        const start = m.index;
        const end = start + m[0].length;
        if (PLACEHOLDER.test(target) || PATTERN_NAME.test(target) || describedAsAbsent(para.text, start, end)) continue;
        if (ILLUSTRATIVE.test(sentenceHead(para.text, start))) continue;
        if (ref.bare && ARTIFACT.test(sentenceAround(para.text, start, end))) continue;
        const repoRel = path.relative(root, resolved[0]).split(path.sep).join("/") + (ref.rel.endsWith("/") ? "/" : "");
        broken.push({ finding: { file: doc.file, line: para.line + newlinesBefore(para.text, start), kind: "broken_path", text: span }, repoRel });
      }
    }
  }
  const ignored = gitIgnored(root, [...new Set(broken.map((b) => b.repoRel))]);
  return broken.filter((b) => !ignored.has(b.repoRel)).map((b) => b.finding);
}

/** Paths git ignores: generated or local-only files that a fresh checkout never has. */
function gitIgnored(root: string, rels: string[]): Set<string> {
  if (rels.length === 0) return new Set();
  const res = spawnSync("git", ["check-ignore", "--stdin"], { cwd: root, input: rels.join("\n"), encoding: "utf8" });
  return new Set(res.status === 0 ? res.stdout.split("\n").filter(Boolean) : []);
}

function readScripts(packageJson: string): string[] {
  try {
    return Object.keys(JSON.parse(fs.readFileSync(packageJson, "utf8")).scripts ?? {});
  } catch {
    return [];
  }
}

function missingScripts(root: string, docs: Doc[], repo: () => RepoFiles): AuditFinding[] {
  const rootPackage = path.join(root, "package.json");
  if (!fs.existsSync(rootPackage)) return [];
  const rootScripts = new Set(readScripts(rootPackage));
  let workspaceScripts: Set<string> | undefined;
  // A monorepo doc names scripts of its packages too, so any package.json defining the name counts.
  const definedAnywhere = (name: string): boolean =>
    (workspaceScripts ??= new Set(repo().files.filter((f) => path.posix.basename(f) === "package.json").flatMap((f) => readScripts(path.join(root, f))))).has(name);

  const findings: AuditFinding[] = [];
  for (const doc of docs) {
    for (const para of doc.paragraphs) {
      for (const m of para.text.matchAll(RUN_SCRIPT)) {
        const name = m[2].replace(/[.:,]+$/, "");
        if (NOT_A_SCRIPT.has(name.toLowerCase()) || /^[A-Z_]+$/.test(name)) continue;
        // `bun run src/index.ts` and `yarn run tsc` run a file or a bin, not a script.
        if (name.includes("/") || /\.[cm]?[jt]sx?$|\.sh$/.test(name)) continue;
        if (rootScripts.has(name) || definedAnywhere(name) || fs.existsSync(path.join(root, "node_modules", ".bin", name))) continue;
        if (describedAsAbsent(para.text, m.index, m.index + m[0].length)) continue;
        findings.push({ file: doc.file, line: para.line + newlinesBefore(para.text, m.index), kind: "missing_script", text: `${m[1]} run ${name}` });
      }
    }
  }
  return findings;
}

function normalizeRule(text: string): string | null {
  if (text.trimStart().startsWith("#")) return null;
  const norm = ruleText(text).replace(/[.;:,!]+$/, "").trim().toLowerCase();
  return norm.length >= 25 && /[a-z]/.test(norm) ? norm : null;
}

function duplicateRules(docs: Doc[]): AuditFinding[] {
  const firstSeen = new Map<string, { file: string; line: number }>();
  const findings: AuditFinding[] = [];
  for (const doc of docs) {
    const inThisDoc = new Set<string>();
    for (const { line, text } of doc.paragraphs) {
      const norm = normalizeRule(text);
      if (!norm || inThisDoc.has(norm)) continue;
      inThisDoc.add(norm);
      const first = firstSeen.get(norm);
      if (!first) firstSeen.set(norm, { file: doc.file, line });
      else findings.push({ file: doc.file, line, kind: "duplicate_rule", text: `also in ${first.file}:${first.line}: ${ruleText(text)}` });
    }
  }
  return findings;
}

async function enforceableRules(root: string, docs: Doc[], repo: () => RepoFiles): Promise<AuditFinding[]> {
  const matches = docs.filter((d) => !d.scoped).flatMap(ruleMatches);
  if (matches.length === 0) return [];
  const checked = repo().files.filter((f) => !inSkippedDir(f));
  const langs = languagesByCount(checked);
  if (langs.length === 0) return [];

  const drafts: Draft[] = [];
  const ids = new Set<string>();
  for (const m of matches) {
    const lang = candidateLanguage(m.verb, m.span, langs);
    const draft = lang && draftRule(m.verb, m.span, lang);
    if (!lang || !draft || ids.has(draft.id)) continue;
    const parsed = DeclarativeCheckSchema.safeParse({
      id: draft.id,
      lessonId: m.doc.file,
      scope: [lang.extensions.length > 1 ? `**/*.{${lang.extensions.join(",")}}` : `**/*.${lang.extensions[0]}`],
      exclude: candidateExclude(lang, m.sentence),
      severity: "warning",
      description: m.sentence,
      sourceRef: `${m.doc.file}:${m.line}`,
      rule: { ...draft.rule, message: m.sentence },
    });
    if (!parsed.success) continue;
    ids.add(draft.id);
    const finding: EnforceableFinding = { file: m.doc.file, line: m.line, kind: "enforceable", text: m.sentence, candidate: parsed.data, status: "unmeasured" };
    drafts.push({ finding, needle: draft.needle, prefilter: draft.prefilter, lang });
  }
  await measureHeadDebt(root, drafts, repo().git, checked);
  return drafts.map((d) => d.finding);
}

/** The checks of .context/checks/, or none when a check file fails to parse: `dowel check` reports that file. */
function loadChecks(root: string): DeclarativeCheck[] {
  try {
    return loadAllChecks(root);
  } catch {
    return [];
  }
}

/** Ids already in .context/checks/; a check file that fails to parse still claims the id in its name. */
function existingCheckIds(root: string, checks: DeclarativeCheck[]): Set<string> {
  const dir = getChecksDir(root);
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  return new Set([...names.flatMap((f) => /^(.+)\.check\.(?:ya?ml|json)$/.exec(f)?.[1] ?? []), ...checks.map((c) => c.id)]);
}

/** Checks `dowel check` runs on no file because their exclude list removes every file their scope matches. */
function deadChecks(root: string, checks: DeclarativeCheck[], repo: () => RepoFiles): AuditFinding[] {
  const dir = path.relative(root, getChecksDir(root)).split(path.sep).join("/");
  return checks.flatMap((check) => {
    if (check.exclude.length === 0) return [];
    const inScope = picomatch(check.scope, { dot: true });
    const excluded = picomatch(check.exclude, { dot: true });
    const scoped = repo().files.filter((f) => !inSkippedDir(f) && inScope(f));
    if (scoped.length === 0 || scoped.some((f) => !excluded(f))) return [];
    const file = ["yaml", "yml", "json"].map((ext) => `${dir}/${check.id}.check.${ext}`).find((f) => fs.existsSync(path.join(root, f))) ?? dir;
    return [{ file, line: 1, kind: "dead_check" as const, text: `${check.id} never runs: its exclude list removes all ${plural(scoped.length, "file")} its scope matches` }];
  });
}

const plural = (n: number, noun: string): string => `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;
const clip = (s: string, max = 160): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

const STATUS_LABELS: Record<CandidateStatus, string> = {
  written: "written",
  ready: "ready to write",
  exists: "already in .context/checks",
  violated: "violated at HEAD",
  unmeasured: "unmeasured without typescript",
};

const KIND_LABELS: Record<AuditFinding["kind"], string> = {
  broken_path: "broken path",
  missing_script: "missing script",
  duplicate_rule: "duplicate rule",
  dead_check: "dead check",
  enforceable: "enforceable",
};

function summarize(findings: AuditFinding[]): string[] {
  const parts = (["broken_path", "missing_script", "duplicate_rule", "dead_check"] as const)
    .map((kind) => [findings.filter((f) => f.kind === kind).length, KIND_LABELS[kind]] as const)
    .filter(([n]) => n > 0)
    .map(([n, noun]) => plural(n, noun));
  const candidates = findings.filter((f): f is EnforceableFinding => f.kind === "enforceable");
  if (candidates.length > 0) {
    const detail = (Object.keys(STATUS_LABELS) as CandidateStatus[])
      .map((s) => [candidates.filter((f) => f.status === s).length, STATUS_LABELS[s]] as const)
      .filter(([n]) => n > 0)
      .map(([n, label]) => `${n} ${label}`);
    parts.push(`${plural(candidates.length, "enforceable rule")} (${detail.join(", ")})`);
  }
  return parts;
}

export function formatAuditReport(report: AuditReport): string {
  const lines: string[] = [];
  if (report.files.length === 0) {
    lines.push("No agent instruction files found (AGENTS.md, CLAUDE.md, .cursor/rules/*.mdc, .github/copilot-instructions.md).");
  }
  for (const f of report.files) {
    const parts = summarize(report.findings.filter((x) => x.file === f.file));
    const tokens = `${f.estTokens.toLocaleString("en-US")} ${f.everyTurn ? "tokens/turn" : "tokens when applied"}`;
    lines.push(`${f.file}: ${tokens}, ${parts.length > 0 ? parts.join(", ") : "no findings"}`);
  }
  if (report.files.length > 1) {
    const parts = summarize(report.findings);
    const everyTurn = report.files.filter((f) => f.everyTurn).length;
    const loaded = everyTurn < report.files.length ? ` (${everyTurn} loaded every turn)` : "";
    lines.push(`Total: ${report.totalTokens.toLocaleString("en-US")} tokens/turn across ${report.files.length} files${loaded}${parts.map((p) => `, ${p}`).join("")}`);
  }
  if (report.findings.length > 0) lines.push("");
  for (const f of report.findings) {
    const detail =
      f.kind === "enforceable"
        ? `${f.candidate.id} [${f.candidate.rule.type}] ${STATUS_LABELS[f.status]}${f.firstViolation ? ` (${f.firstViolation})` : ""}: ${clip(f.text)}`
        : clip(f.text);
    lines.push(`  ${f.file}:${f.line}  ${KIND_LABELS[f.kind]}  ${detail}`);
  }
  return lines.join("\n");
}
