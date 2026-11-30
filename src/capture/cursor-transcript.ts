import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

function normalizeRelativePath(filePath: string, repoRoot: string): string {
  const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(repoRoot, filePath);
  const rel = path.relative(path.resolve(repoRoot), resolved).replace(/\\/g, "/");
  return rel.startsWith("..") ? filePath.replace(/\\/g, "/") : rel;
}

/**
 * Discovers Cursor agent transcripts (JSON / JSONL) in repo-local `.cursor/transcripts/`,
 * `$CURSOR_TRANSCRIPTS_DIR`, or `~/.cursor/projects/<encoded>/agent-transcripts/`.
 */
export function discoverCursorTranscripts(repoRoot: string, limit = 20): string[] {
  const candidates: string[] = [];
  const encoded = path.resolve(repoRoot).replace(/[^a-zA-Z0-9]/g, "-");
  const searchDirs = [
    path.join(repoRoot, ".cursor", "transcripts"),
    process.env.CURSOR_TRANSCRIPTS_DIR,
    path.join(os.homedir(), ".cursor", "projects", encoded, "agent-transcripts"),
  ].filter((d): d is string => Boolean(d));

  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (entry.endsWith(".jsonl") || entry.endsWith(".json")) {
        candidates.push(path.join(dir, entry));
      }
    }
  }

  return candidates
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    .slice(0, limit);
}

interface CursorMessage {
  role?: string;
  type?: string;
  text?: string;
  content?: string | Array<{ type?: string; text?: string; file_path?: string; path?: string }>;
  timestamp?: string;
  files?: string[];
  error?: string;
}

function loadCursorMessages(raw: string): { messages: CursorMessage[]; branch?: string; sessionId?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { messages: [] };
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as {
        id?: string;
        sessionId?: string;
        branch?: string;
        messages?: CursorMessage[];
        conversation?: CursorMessage[];
      };
      if (Array.isArray(obj.messages) || Array.isArray(obj.conversation)) {
        return {
          messages: obj.messages ?? obj.conversation ?? [],
          branch: obj.branch,
          sessionId: obj.sessionId ?? obj.id,
        };
      }
    } catch {
      // fall through to JSONL
    }
  }
  const messages: CursorMessage[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      messages.push(JSON.parse(line) as CursorMessage);
    } catch {
      // ignore invalid lines
    }
  }
  return { messages };
}

/**
 * Parses a Cursor agent transcript (JSON or JSONL) into a locally-redacted, verbatim-preserving `SessionSummary`.
 */
export function parseCursorTranscriptFile(
  transcriptPath: string,
  repoRoot: string,
  repoSlug: string,
): SessionSummary {
  const raw = fs.readFileSync(transcriptPath, "utf8");
  const parsed = loadCursorMessages(raw);
  const sessionId = parsed.sessionId ?? `cursor-${path.basename(transcriptPath).replace(/\.(jsonl|json)$/, "")}`;

  let firstDate: string | undefined;
  let totalRedactions = 0;
  const touchedPaths = new Set<string>();
  const corrections: string[] = [];
  const toolErrors: string[] = [];
  const userPrompts: string[] = [];
  const signals: SessionSignal[] = [];

  for (const msg of parsed.messages) {
    if (!firstDate && typeof msg.timestamp === "string" && /^\d{4}-\d{2}-\d{2}/.test(msg.timestamp)) {
      firstDate = msg.timestamp.slice(0, 10);
    }
    if (Array.isArray(msg.files)) {
      for (const f of msg.files) {
        if (typeof f === "string" && f.trim()) touchedPaths.add(normalizeRelativePath(f.trim(), repoRoot));
      }
    }
    if (typeof msg.error === "string" && msg.error.trim()) {
      const red = redactSecrets(msg.error.slice(0, 260));
      totalRedactions += red.redactionCount;
      toolErrors.push(red.text.replace(/\s+/g, " ").trim());
    }

    let text = "";
    if (typeof msg.text === "string") text = msg.text;
    else if (typeof msg.content === "string") text = msg.content;
    else if (Array.isArray(msg.content)) {
      const parts: string[] = [];
      for (const b of msg.content) {
        if (b.text) parts.push(b.text);
        const fp = b.file_path ?? b.path;
        if (typeof fp === "string" && fp.trim()) touchedPaths.add(normalizeRelativePath(fp.trim(), repoRoot));
      }
      text = parts.join(" ");
    }

    const role = (msg.role ?? msg.type ?? "").toLowerCase();
    if (role === "user" && text.trim()) {
      const red = redactSecrets(text.trim());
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
          evidence: `cursor:${sessionId}`,
        });
      }
    }
  }

  const date = firstDate ?? new Date().toISOString().slice(0, 10);
  const summaryBase =
    userPrompts.length > 0
      ? `Cursor session (${touchedPaths.size} files, ${corrections.length} corrections): ${userPrompts[0]}`
      : `Cursor session (${touchedPaths.size} files touched, ${toolErrors.length} tool errors)`;

  return SessionSummarySchema.parse({
    id: sessionId,
    date,
    repoSlug,
    branch: parsed.branch,
    agent: "cursor",
    touchedPaths: [...touchedPaths].sort(),
    summary: summaryBase.slice(0, 320),
    corrections: corrections.slice(0, 25),
    toolErrors: toolErrors.slice(0, 20),
    signals: signals.slice(0, 25),
    redactionsApplied: totalRedactions,
    createdAt: new Date().toISOString(),
  });
}
