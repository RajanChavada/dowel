import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionSignal, SessionSummary, SessionSummarySchema } from "../core/schemas.js";
import { redactSecrets } from "./redact.js";

const PATCH_HEADER = /\*\*\*\s+(?:(?:Update|Add|Delete)\s+File|Move\s+to):\s+([^\r\n]+)/g;

/** Paths named by `*** Update|Add|Delete File:` and `*** Move to:` headers of an `apply_patch` body, in order, once each. */
export function patchPaths(text: string): string[] {
  return [...new Set([...text.matchAll(PATCH_HEADER)].map((m) => m[1].trim()).filter(Boolean))];
}

const CORRECTION_CUES = [
  /\bdon'?t\b/i,
  /\bstop\s+(?:adding|using|creating|wrapping)/i,
  /\binstead\s+of\b/i,
  /\bnever\s+(?:use|call|add|commit|hardcode|skip|delete|omit|leak|bypass)/i,
  /\brevert\b/i,
  /\byou\s+forgot\b/i,
  /\bmake\s+sure\s+to\b/i,
  /\balways\s+(?:add|include|use|test|validate|export|check|keep)/i,
  /\bshould\s+have\b/i,
];

function walkJsonl(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsonl(full, out);
    else if (entry.name.endsWith(".jsonl")) out.push(full);
  }
}

function normalizeRelativePath(filePath: string, repoRoot: string): string {
  const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(repoRoot, filePath);
  const rel = path.relative(path.resolve(repoRoot), resolved).replace(/\\/g, "/");
  return rel.startsWith("..") ? filePath.replace(/\\/g, "/") : rel;
}

/**
 * Discovers OpenAI Codex CLI session JSONL transcripts under `~/.codex/sessions/` (or `CODEX_HOME/sessions/`)
 * whose `session_meta.payload.cwd` belongs to `repoRoot`.
 */
export function discoverCodexTranscripts(repoRoot: string, limit = 20): string[] {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const sessionsDir = path.join(codexHome, "sessions");
  const all: string[] = [];
  walkJsonl(sessionsDir, all);

  const absRepo = fs.existsSync(repoRoot) ? fs.realpathSync(repoRoot) : path.resolve(repoRoot);
  const matching: Array<{ file: string; mtimeMs: number }> = [];

  for (const file of all) {
    try {
      const head = fs.readFileSync(file, "utf8").split(/\r?\n/, 5);
      let belongs = false;
      for (const line of head) {
        if (!line.trim()) continue;
        const parsed = JSON.parse(line) as { type?: string; payload?: { cwd?: string }; cwd?: string };
        const cwd = parsed.payload?.cwd ?? parsed.cwd;
        if (cwd) {
          const resolvedCwd = fs.existsSync(cwd) ? fs.realpathSync(cwd) : path.resolve(cwd);
          if (resolvedCwd === absRepo || resolvedCwd.startsWith(absRepo + path.sep)) {
            belongs = true;
            break;
          }
        }
      }
      if (belongs) matching.push({ file, mtimeMs: fs.statSync(file).mtimeMs });
    } catch {
      // ignore malformed files
    }
  }

  return matching
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit)
    .map((x) => x.file);
}

/**
 * Parses an OpenAI Codex CLI session JSONL file into a locally-redacted, verbatim-preserving `SessionSummary`.
 */
export function parseCodexTranscriptFile(
  transcriptPath: string,
  repoRoot: string,
  repoSlug: string,
): SessionSummary {
  const raw = fs.readFileSync(transcriptPath, "utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);

  let sessionId = `codex-${path.basename(transcriptPath, ".jsonl")}`;
  let branch: string | undefined;
  let firstDate: string | undefined;
  let totalRedactions = 0;

  const touchedPaths = new Set<string>();
  const corrections: string[] = [];
  const toolErrors: string[] = [];
  const userPrompts: string[] = [];
  const signals: SessionSignal[] = [];

  for (const line of lines) {
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const ts = typeof entry.timestamp === "string" ? entry.timestamp : undefined;
    if (!firstDate && ts && /^\d{4}-\d{2}-\d{2}/.test(ts)) firstDate = ts.slice(0, 10);

    const payload = (entry.payload ?? entry) as Record<string, unknown>;
    if (entry.type === "session_meta") {
      if (typeof payload.id === "string") sessionId = `codex-${payload.id}`;
      const git = payload.git as { branch?: string } | undefined;
      if (git?.branch) branch = git.branch;
      continue;
    }

    // User messages (`event_msg` with `user_message` or `response_item` with `role: "user"`)
    let userText = "";
    if (entry.type === "event_msg" && payload.type === "user_message" && typeof payload.message === "string") {
      userText = payload.message;
    } else if (entry.type === "response_item" && payload.role === "user") {
      if (typeof payload.content === "string") {
        userText = payload.content;
      } else if (Array.isArray(payload.content)) {
        userText = payload.content
          .map((c: { text?: string }) => c?.text ?? "")
          .filter(Boolean)
          .join(" ");
      }
    } else if (entry.role === "user" && typeof entry.content === "string") {
      userText = entry.content;
    }

    if (userText.trim()) {
      const red = redactSecrets(userText.trim());
      totalRedactions += red.redactionCount;
      const clean = red.text.replace(/\s+/g, " ").trim();
      userPrompts.push(clean.slice(0, 220));
      if (CORRECTION_CUES.some((re) => re.test(clean))) {
        const verbatimQuote = clean.slice(0, 600);
        const snippet = clean.slice(0, 240);
        corrections.push(verbatimQuote);
        const kind = /\balways\b|\bmake sure\b|\bforgot\b/i.test(clean) ? "add_z" : "less_of_y";
        signals.push({
          kind,
          paths: [...touchedPaths].slice(-5),
          summary: snippet,
          verbatimQuote,
          evidence: `codex:${sessionId}`,
        });
      }
    }

    // Extract touched paths from tool/function calls or apply_patch payloads
    if (entry.type === "response_item" && (payload.type === "function_call" || payload.type === "custom_tool_call")) {
      const argStr = typeof payload.arguments === "string" ? payload.arguments : typeof payload.input === "string" ? payload.input : "";
      for (const p of patchPaths(argStr)) touchedPaths.add(normalizeRelativePath(p, repoRoot));
      try {
        const parsedArgs = JSON.parse(argStr) as Record<string, unknown>;
        const fp = parsedArgs.file_path ?? parsedArgs.path;
        if (typeof fp === "string" && fp.trim()) touchedPaths.add(normalizeRelativePath(fp.trim(), repoRoot));
      } catch {
        // non-JSON patch input already scanned above
      }
    }

    if (entry.type === "response_item" && payload.type === "function_call_output") {
      const out = typeof payload.output === "string" ? payload.output : "";
      if (/exit code [1-9]|error:|traceback|failed/i.test(out)) {
        const red = redactSecrets(out.slice(0, 260));
        totalRedactions += red.redactionCount;
        toolErrors.push(red.text.replace(/\s+/g, " ").trim());
      }
    }
  }

  const date = firstDate ?? new Date().toISOString().slice(0, 10);
  const summaryBase =
    userPrompts.length > 0
      ? `Codex session (${touchedPaths.size} files, ${corrections.length} corrections): ${userPrompts[0]}`
      : `Codex session (${touchedPaths.size} files touched, ${toolErrors.length} tool errors)`;

  return SessionSummarySchema.parse({
    id: sessionId,
    date,
    repoSlug,
    branch,
    agent: "codex",
    touchedPaths: [...touchedPaths].sort(),
    summary: summaryBase.slice(0, 320),
    corrections: corrections.slice(0, 25),
    toolErrors: toolErrors.slice(0, 20),
    signals: signals.slice(0, 25),
    redactionsApplied: totalRedactions,
    createdAt: new Date().toISOString(),
  });
}
