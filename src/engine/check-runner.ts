import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import type ts from "typescript";
import { CheckViolation, DeclarativeCheck } from "../core/schemas.js";
import { requireTypeScript } from "../core/typescript.js";
import { loadAllChecks } from "./check-generator.js";

function walkFiles(dir: string, repoRoot: string, out: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist" || entry.name === ".context") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, repoRoot, out);
    } else if (entry.isFile()) {
      out.push(path.relative(repoRoot, full).replace(/\\/g, "/"));
    }
  }
}

function getLineNumber(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

function runAstForbidCall(
  check: DeclarativeCheck,
  repoRoot: string,
  relFile: string,
  content: string,
  callee: string,
  insideFunctionMatching?: string,
): CheckViolation[] {
  const ts = requireTypeScript(repoRoot);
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
  check: DeclarativeCheck,
  repoRoot: string,
  relFile: string,
  content: string,
  modulePattern: string,
): CheckViolation[] {
  const ts = requireTypeScript(repoRoot);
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
  check: DeclarativeCheck,
  repoRoot: string,
  relFile: string,
  content: string,
  classPattern: string,
): CheckViolation[] {
  const ts = requireTypeScript(repoRoot);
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
  check: DeclarativeCheck,
  repoRoot: string,
  relFile: string,
  content: string,
  kind: string,
  textPattern: string,
): CheckViolation[] {
  const ts = requireTypeScript(repoRoot);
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

/** Why typescript cannot load for `repoRoot`, or null when it can. */
function typescriptUnavailable(repoRoot: string): string | null {
  try {
    requireTypeScript(repoRoot);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Without `onSkip`, an AST rule that cannot load typescript throws. With it, that rule is reported to `onSkip`
 * and skipped, and every other rule still runs.
 */
export function evaluateChecksOnFiles(
  repoRoot: string,
  checks: DeclarativeCheck[],
  targetFiles?: string[],
  onSkip?: (checkId: string, reason: string) => void,
): CheckViolation[] {
  let files: string[];
  if (targetFiles && targetFiles.length > 0) {
    files = targetFiles
      .map((f) => (path.isAbsolute(f) ? path.relative(repoRoot, f) : f).replace(/\\/g, "/"))
      .filter((f) => fs.existsSync(path.join(repoRoot, f)));
  } else {
    files = [];
    walkFiles(repoRoot, repoRoot, files);
  }

  const violations: CheckViolation[] = [];
  // probed once, at the first in-scope AST rule, so a run that parses no code never loads typescript
  let unavailable: string | null | undefined;

  for (const check of checks) {
    const matchScope = picomatch(check.scope, { dot: true });
    const matchExclude = check.exclude.length > 0 ? picomatch(check.exclude, { dot: true }) : () => false;

    for (const relFile of files) {
      if (!matchScope(relFile) || matchExclude(relFile)) continue;
      if (onSkip && check.rule.type.startsWith("ast_")) {
        if (unavailable === undefined) unavailable = typescriptUnavailable(repoRoot);
        if (unavailable) {
          onSkip(check.id, unavailable);
          break;
        }
      }
      const fullPath = path.join(repoRoot, relFile);
      const content = fs.readFileSync(fullPath, "utf8");

      switch (check.rule.type) {
        case "regex_forbid": {
          const flags = check.rule.flags.includes("g") ? check.rule.flags : `${check.rule.flags}g`;
          const re = new RegExp(check.rule.pattern, flags);
          let m: RegExpExecArray | null;
          while ((m = re.exec(content)) !== null) {
            violations.push({
              checkId: check.id,
              lessonId: check.lessonId,
              file: relFile,
              line: getLineNumber(content, m.index),
              severity: check.severity,
              message: check.rule.message,
              fixHint: check.rule.fixHint,
              sourceRef: check.sourceRef,
            });
            if (m[0].length === 0) re.lastIndex++;
          }
          break;
        }
        case "ast_forbid_call": {
          violations.push(
            ...runAstForbidCall(check, repoRoot, relFile, content, check.rule.callee, check.rule.insideFunctionMatching),
          );
          break;
        }
        case "ast_forbid_import": {
          violations.push(...runAstForbidImport(check, repoRoot, relFile, content, check.rule.modulePattern));
          break;
        }
        case "ast_forbid_instanceof": {
          violations.push(...runAstForbidInstanceof(check, repoRoot, relFile, content, check.rule.classPattern));
          break;
        }
        case "ast_forbid_node": {
          violations.push(...runAstForbidNode(check, repoRoot, relFile, content, check.rule.kind, check.rule.textPattern));
          break;
        }
        case "paired_test_require": {
          violations.push(
            ...runPairedTestRequire(
              check,
              repoRoot,
              relFile,
              check.rule.testFileSuffix,
              check.rule.requiredPatternInTest,
            ),
          );
          break;
        }
      }
    }
  }

  return violations;
}

export function runRepoChecks(
  repoRoot: string,
  targetFiles?: string[],
  onSkip?: (checkId: string, reason: string) => void,
): CheckViolation[] {
  const checks = loadAllChecks(repoRoot);
  return evaluateChecksOnFiles(repoRoot, checks, targetFiles, onSkip);
}
