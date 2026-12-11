import fs from "node:fs";
import path from "node:path";
import { normalizeRel } from "./roster.js";

const PLAIN = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/; // file(12,3): error TS2322: ...
const PRETTY = /^(.+?):(\d+):\d+ - error (TS\d+): (.*)$/; // file:12:3 - error TS2322: ...
// Python linters / typecheckers: mypy, pyright, ruff (`file.py:12:5: error: ...` or `  file.py:12:5 - error: ...`)
const PY_DIAG = /^\s*(.+?\.py):(\d+)(?::\d+)?(?:\s*-\s*|\s*:\s*)(?:error|Error)(?:\s*\[([^\]]+)\])?:\s*(.*)$/;
// Python traceback frames & exception lines (matches built-in & custom *Error/*Exception classes)
const PY_FRAME = /^\s*File "([^"]+)", line (\d+)(?:, in (.+))?$/;
const PY_EXC = /^((?:[a-zA-Z_][\w]*\.)*[A-Z][\w]*(?:Error|Exception|Warning))(?::\s*(.*))?$/;

export interface SeamError {
  file: string;
  line: number;
  code: string;
  message: string;
  /** The compiler's indented follow-up lines: why the types differ, where a declaration lives. */
  detail: string[];
}

function relPath(raw: string, root?: string): string {
  let file = raw.trim();
  if (root && path.isAbsolute(file)) {
    const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
    if (file.startsWith(realRoot + path.sep)) file = path.relative(realRoot, file);
    else if (file.startsWith(root + path.sep)) file = path.relative(root, file);
  }
  return normalizeRel(file);
}

function isRepoPythonFrame(file: string): boolean {
  if (!file || file.startsWith("<") || path.isAbsolute(file)) return false;
  return !file.includes(".venv/") && !file.includes("site-packages/") && !file.startsWith("..");
}

/**
 * Parses compiler/typecheck/traceback diagnostics across TypeScript (`tsc`) and Python
 * (`mypy`, `pyright`, `ruff`, `py_compile`, `python` / `pytest` tracebacks).
 * Paths under `root` are normalized to repo-relative POSIX paths.
 */
export function parseTypecheckErrors(output: string, root?: string): SeamError[] {
  const errors: SeamError[] = [];
  let current: SeamError | null = null;
  let pyFrames: Array<{ file: string; line: number; codeLine?: string }> = [];

  for (const line of output.split("\n")) {
    const m = PLAIN.exec(line) ?? PRETTY.exec(line);
    if (m) {
      pyFrames = [];
      current = { file: relPath(m[1], root), line: Number(m[2]), code: m[3], message: m[4], detail: [] };
      errors.push(current);
      continue;
    }

    const pm = PY_DIAG.exec(line);
    if (pm) {
      pyFrames = [];
      current = { file: relPath(pm[1], root), line: Number(pm[2]), code: pm[3] || "PY_ERROR", message: pm[4], detail: [] };
      errors.push(current);
      continue;
    }

    const fm = PY_FRAME.exec(line);
    if (fm) {
      current = null;
      pyFrames.push({ file: relPath(fm[1], root), line: Number(fm[2]) });
      continue;
    }

    if (pyFrames.length > 0) {
      const em = PY_EXC.exec(line.trim());
      if (em) {
        const repoFrames = pyFrames.filter((f) => isRepoPythonFrame(f.file));
        const chosen = repoFrames[repoFrames.length - 1];
        if (chosen) {
          const detail: string[] = [];
          if (chosen.codeLine) detail.push(`  ${chosen.codeLine}`);
          if (repoFrames.length > 1) {
            for (const f of repoFrames.slice(0, -1).slice(-2)) {
              detail.push(`  called from ${f.file}:${f.line}${f.codeLine ? ` (${f.codeLine})` : ""}`);
            }
          }
          errors.push({
            file: chosen.file,
            line: chosen.line,
            code: em[1],
            message: em[2] ? `${em[1]}: ${em[2]}` : em[1],
            detail,
          });
        }
        pyFrames = [];
        continue;
      }
      if (/^\s+\S/.test(line) && !pyFrames[pyFrames.length - 1].codeLine && !/^\s*\^+\s*$/.test(line)) {
        pyFrames[pyFrames.length - 1].codeLine = line.trim();
        continue;
      }
      if (line.trim() === "" || line.startsWith("Traceback ")) {
        if (line.startsWith("Traceback ")) pyFrames = [];
        continue;
      }
    }

    if (current && /^\s+\S/.test(line)) {
      current.detail.push(line.trimEnd());
    } else {
      current = null;
    }
  }
  return errors;
}

export const parseSeamErrors = parseTypecheckErrors;
