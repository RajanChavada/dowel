import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import type ts from "typescript";
import { CheckRuleSpec, CheckViolation, DeclarativeCheck } from "../core/schemas.js";
import { requireTypeScript } from "../core/typescript.js";
import { loadAllChecks } from "./check-generator.js";

type TypeScript = typeof import("typescript");
type AstRule = Extract<CheckRuleSpec, { type: "ast_forbid_call" | "ast_forbid_import" | "ast_forbid_instanceof" | "ast_forbid_node" }>;

/** The rule types that parse code, so need typescript. */
const AST_RULE_TYPES: ReadonlySet<string> = new Set<AstRule["type"]>([
  "ast_forbid_call",
  "ast_forbid_import",
  "ast_forbid_instanceof",
  "ast_forbid_node",
]);

const isAstRule = (rule: CheckRuleSpec): rule is AstRule => AST_RULE_TYPES.has(rule.type);

/** The directories `dowel check` never walks. */
export const SKIPPED_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git", "dist", ".context"]);

/** Every file under `repoRoot` outside `SKIPPED_DIRS`, as repo-relative posix paths: what a whole-tree `dowel check` reads. */
export function listAllFiles(repoRoot: string, dir = repoRoot, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listAllFiles(repoRoot, full, out);
    else if (entry.isFile()) out.push(path.relative(repoRoot, full).split(path.sep).join("/"));
  }
  return out;
}

function getLineNumber(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

function runAstForbidCall(
  ts: TypeScript,
  check: DeclarativeCheck,
  relFile: string,
  content: string,
  callee: string,
  insideFunctionMatching?: string,
): CheckViolation[] {
  const violations: CheckViolation[] = [];
  const sf = ts.createSourceFile(relFile, content, ts.ScriptTarget.Latest, true);
  const fnRe = insideFunctionMatching ? new RegExp(insideFunctionMatching) : null;

  const visit = (node: ts.Node, enclosingFn: string | null): void => {
    let nextFn = enclosingFn;
    if (ts.isFunctionDeclaration(node) && node.name) {
      nextFn = node.name.text;
    } else if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) {
      nextFn = node.name.text;
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      nextFn = node.name.text;
    }

    if (ts.isCallExpression(node)) {
      const exprText = node.expression.getText(sf);
      const matchesCallee = exprText === callee || exprText.endsWith(`.${callee}`);
      const matchesEnclosing = !fnRe || (nextFn !== null && fnRe.test(nextFn));
      if (matchesCallee && matchesEnclosing) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push({
          checkId: check.id,
          lessonId: check.lessonId,
          file: relFile,
          line: pos.line + 1,
          severity: check.severity,
          message: check.rule.message,
          fixHint: check.rule.fixHint,
          sourceRef: check.sourceRef,
        });
      }
    }

    ts.forEachChild(node, (child) => visit(child, nextFn));
  };

  visit(sf, null);
  return violations;
}

function runAstForbidImport(
  ts: TypeScript,
  check: DeclarativeCheck,
  relFile: string,
  content: string,
  modulePattern: string,
): CheckViolation[] {
  const violations: CheckViolation[] = [];
  const sf = ts.createSourceFile(relFile, content, ts.ScriptTarget.Latest, true);
  const re = new RegExp(modulePattern);

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const mod = node.moduleSpecifier.text;
      if (re.test(mod)) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push({
          checkId: check.id,
          lessonId: check.lessonId,
          file: relFile,
          line: pos.line + 1,
          severity: check.severity,
          message: check.rule.message,
          fixHint: check.rule.fixHint,
          sourceRef: check.sourceRef,
        });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

function runAstForbidInstanceof(
  ts: TypeScript,
  check: DeclarativeCheck,
  relFile: string,
  content: string,
  classPattern: string,
): CheckViolation[] {
  const violations: CheckViolation[] = [];
  const sf = ts.createSourceFile(relFile, content, ts.ScriptTarget.Latest, true);
  const re = new RegExp(classPattern);

  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
    ) {
      const rhs = node.right.getText(sf);
      if (re.test(rhs)) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push({
          checkId: check.id,
          lessonId: check.lessonId,
          file: relFile,
          line: pos.line + 1,
          severity: check.severity,
          message: check.rule.message,
          fixHint: check.rule.fixHint,
          sourceRef: check.sourceRef,
        });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

function runAstForbidNode(
  ts: TypeScript,
  check: DeclarativeCheck,
  relFile: string,
  content: string,
  kind: string,
  textPattern: string,
): CheckViolation[] {
  const targetKind = (ts.SyntaxKind as unknown as Record<string, ts.SyntaxKind | undefined>)[kind];
  if (typeof targetKind !== "number") {
    throw new Error(`Check ${check.id}: unknown ts.SyntaxKind "${kind}"`);
  }
  const violations: CheckViolation[] = [];
  const sf = ts.createSourceFile(relFile, content, ts.ScriptTarget.Latest, true);
  const re = new RegExp(textPattern);

  const visit = (node: ts.Node): void => {
    if (node.kind === targetKind && re.test(node.getText(sf))) {
      const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      violations.push({
        checkId: check.id,
        lessonId: check.lessonId,
        file: relFile,
        line: pos.line + 1,
        severity: check.severity,
        message: check.rule.message,
        fixHint: check.rule.fixHint,
        sourceRef: check.sourceRef,
      });
      // Report the outermost match only, so a nested match is not counted twice.
      return;
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

function runPairedTestRequire(
  check: DeclarativeCheck,
  repoRoot: string,
  relFile: string,
  testFileSuffix: string,
  requiredPatternInTest: string,
): CheckViolation[] {
  const ext = path.extname(relFile);
  const baseNoExt = relFile.slice(0, relFile.length - ext.length);
  const candidates = [
    `${baseNoExt}${testFileSuffix}`,
    path.posix.join("tests", `${path.posix.basename(baseNoExt)}${testFileSuffix}`),
    path.posix.join(path.posix.dirname(relFile), "__tests__", `${path.posix.basename(baseNoExt)}${testFileSuffix}`),
  ];

  const re = new RegExp(requiredPatternInTest, "m");
  for (const cand of candidates) {
    const full = path.join(repoRoot, cand);
    if (fs.existsSync(full)) {
      const content = fs.readFileSync(full, "utf8");
      if (re.test(content)) return [];
    }
  }

  return [
    {
      checkId: check.id,
      lessonId: check.lessonId,
      file: relFile,
      line: 1,
      severity: check.severity,
      message: check.rule.message,
      fixHint: check.rule.fixHint ?? `Add matching pattern /${requiredPatternInTest}/ in ${candidates[0]}`,
      sourceRef: check.sourceRef,
    },
  ];
}

function loadTypeScript(repoRoot: string): TypeScript | Error {
  try {
    return requireTypeScript(repoRoot);
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

function runAstRule(ts: TypeScript, check: DeclarativeCheck, rule: AstRule, relFile: string, content: string): CheckViolation[] {
  switch (rule.type) {
    case "ast_forbid_call":
      return runAstForbidCall(ts, check, relFile, content, rule.callee, rule.insideFunctionMatching);
    case "ast_forbid_import":
      return runAstForbidImport(ts, check, relFile, content, rule.modulePattern);
    case "ast_forbid_instanceof":
      return runAstForbidInstanceof(ts, check, relFile, content, rule.classPattern);
    case "ast_forbid_node":
      return runAstForbidNode(ts, check, relFile, content, rule.kind, rule.textPattern);
  }
}

/**
 * Runs `checks` on `targetFiles` (undefined: the whole tree; empty: nothing). Without `onSkip`, an AST rule that cannot
 * load typescript throws. With it, that rule is reported to `onSkip` and skipped, and every other rule still runs.
 */
export function evaluateChecksOnFiles(
  repoRoot: string,
  checks: DeclarativeCheck[],
  targetFiles?: string[],
  onSkip?: (checkId: string, reason: string) => void,
): CheckViolation[] {
  const files = targetFiles
    ? targetFiles
        .map((f) => (path.isAbsolute(f) ? path.relative(repoRoot, f) : f).replace(/\\/g, "/"))
        .filter((f) => fs.existsSync(path.join(repoRoot, f)))
    : listAllFiles(repoRoot);

  const violations: CheckViolation[] = [];
  const read = (relFile: string): string => fs.readFileSync(path.join(repoRoot, relFile), "utf8");
  // loaded once, at the first AST rule with a file in scope, so a run that parses no code never loads typescript
  let typescript: TypeScript | Error | undefined;

  for (const check of checks) {
    const matchScope = picomatch(check.scope, { dot: true });
    const matchExclude = check.exclude.length > 0 ? picomatch(check.exclude, { dot: true }) : () => false;
    const inScope = files.filter((f) => matchScope(f) && !matchExclude(f));
    if (inScope.length === 0) continue;
    const rule = check.rule;

    if (isAstRule(rule)) {
      const ts = (typescript ??= loadTypeScript(repoRoot));
      if (ts instanceof Error) {
        if (!onSkip) throw ts;
        onSkip(check.id, ts.message);
        continue;
      }
      for (const relFile of inScope) violations.push(...runAstRule(ts, check, rule, relFile, read(relFile)));
      continue;
    }

    for (const relFile of inScope) {
      if (rule.type === "paired_test_require") {
        violations.push(...runPairedTestRequire(check, repoRoot, relFile, rule.testFileSuffix, rule.requiredPatternInTest));
        continue;
      }
      const content = read(relFile);
      const flags = rule.flags.includes("g") ? rule.flags : `${rule.flags}g`;
      const re = new RegExp(rule.pattern, flags);
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) {
        violations.push({
          checkId: check.id,
          lessonId: check.lessonId,
          file: relFile,
          line: getLineNumber(content, m.index),
          severity: check.severity,
          message: rule.message,
          fixHint: rule.fixHint,
          sourceRef: check.sourceRef,
        });
        if (m[0].length === 0) re.lastIndex++;
      }
    }
  }

  return violations;
}

/** `.context/checks/` on `targetFiles` (undefined: the whole tree; empty: nothing, without loading a check). */
export function runRepoChecks(
  repoRoot: string,
  targetFiles?: string[],
  onSkip?: (checkId: string, reason: string) => void,
): CheckViolation[] {
  if (targetFiles?.length === 0) return [];
  const checks = loadAllChecks(repoRoot);
  return evaluateChecksOnFiles(repoRoot, checks, targetFiles, onSkip);
}
