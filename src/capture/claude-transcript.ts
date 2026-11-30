import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { SessionSignal, SessionSummary, SessionSummarySchema } from "../core/schemas.js";
import { redactSecrets } from "./redact.js";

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

interface RawJsonlEntry {
  type?: string;
  timestamp?: string;
  sessionId?: string;
  cwd?: string;
  gitBranch?: string;
  message?: {
    role?: string;
    content?: string | Array<{ type?: string; text?: string; name?: string; input?: Record<string, unknown>; is_error?: boolean; content?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  toolUseResult?: { is_error?: boolean; content?: string };
}

export function encodeClaudeProjectPath(repoRoot: string): string {
  return path.resolve(repoRoot).replace(/[^a-zA-Z0-9]/g, "-");
}

export function discoverClaudeTranscripts(repoRoot: string, limit = 20): string[] {
  const base = path.join(os.homedir(), ".claude", "projects", encodeClaudeProjectPath(repoRoot));
  if (!fs.existsSync(base)) return [];
  return fs
    .readdirSync(base)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => path.join(base, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    .slice(0, limit);
}

function normalizeRelativePath(filePath: string, repoRoot: string): string {
  const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(repoRoot, filePath);
  const rel = path.relative(path.resolve(repoRoot), resolved).replace(/\\/g, "/");
  return rel.startsWith("..") ? filePath.replace(/\\/g, "/") : rel;
}

export function parseClaudeTranscriptFile(
  transcriptPath: string,
  repoRoot: string,
  repoSlug: string,
): SessionSummary {
  const raw = fs.readFileSync(transcriptPath, "utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);

  let sessionId = path.basename(transcriptPath, ".jsonl");
  let branch: string | undefined;
  let firstDate: string | undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let totalRedactions = 0;

  const touchedPaths = new Set<string>();
  const corrections: string[] = [];
  const toolErrors: string[] = [];
  const userPrompts: string[] = [];
  const signals: SessionSignal[] = [];

  for (const line of lines) {
    let entry: RawJsonlEntry;
    try {
      entry = JSON.parse(line) as RawJsonlEntry;
    } catch {
      continue;
    }

    if (entry.sessionId) sessionId = entry.sessionId;
    if (entry.gitBranch) branch = entry.gitBranch;
    if (!firstDate && entry.timestamp) {
      firstDate = entry.timestamp.slice(0, 10);
    }

    const msg = entry.message;
    if (!msg) continue;

    if (msg.usage) {
      inputTokens += msg.usage.input_tokens ?? 0;
      outputTokens += msg.usage.output_tokens ?? 0;
    }

    const role = msg.role ?? entry.type;

    if (role === "user") {
      const textChunks: string[] = [];
      if (typeof msg.content === "string") {
        textChunks.push(msg.content);
      } else if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === "text" && block.text) textChunks.push(block.text);
          if (block.type === "tool_result" && block.is_error && typeof block.content === "string") {
            const red = redactSecrets(block.content.slice(0, 260));
            totalRedactions += red.redactionCount;
            toolErrors.push(red.text.replace(/\s+/g, " ").trim());
          }
        }
      }

      const combined = textChunks.join(" ").trim();
      if (combined.length > 0) {
        const red = redactSecrets(combined);
        totalRedactions += red.redactionCount;
        const clean = red.text.replace(/\s+/g, " ").trim();
        userPrompts.push(clean.slice(0, 220));

        if (CORRECTION_CUES.some((re) => re.test(clean))) {
          const snippet = clean.slice(0, 240);
          const verbatimQuote = clean.slice(0, 600);
          corrections.push(verbatimQuote);
          const kind = /\balways\b|\bmake sure\b|\bforgot\b/i.test(clean) ? "add_z" : "less_of_y";
          signals.push({
            kind,
            paths: [...touchedPaths].slice(-5),
            summary: snippet,
            verbatimQuote,
            evidence: `session:${sessionId}`,
          });
        }
      }
    }

    if (role === "assistant" && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block.type === "tool_use" && block.input) {
          const fp = block.input.file_path ?? block.input.path;
          if (typeof fp === "string" && fp.trim().length > 0) {
            touchedPaths.add(normalizeRelativePath(fp.trim(), repoRoot));
          }
        }
      }
    }
  }

  const date = firstDate && /^\d{4}-\d{2}-\d{2}$/.test(firstDate)
    ? firstDate
    : new Date().toISOString().slice(0, 10);

  const summaryBase = userPrompts.length > 0
    ? `Session (${touchedPaths.size} files, ${corrections.length} corrections): ${userPrompts[0]}`
    : `Session (${touchedPaths.size} files touched, ${toolErrors.length} tool errors)`;

  return SessionSummarySchema.parse({
    id: sessionId,
    date,
    repoSlug,
    branch,
    agent: "claude-code",
    touchedPaths: [...touchedPaths].sort(),
    summary: summaryBase.slice(0, 320),
    corrections: corrections.slice(0, 25),
    toolErrors: toolErrors.slice(0, 20),
    signals: signals.slice(0, 25),
    redactionsApplied: totalRedactions,
    tokenUsage: { input: inputTokens, output: outputTokens },
    createdAt: new Date().toISOString(),
  });
}
