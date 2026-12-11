import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { SessionSummary } from "../core/schemas.js";
import { parseClaudeTranscriptFile } from "./claude-transcript.js";
import { parseCodexTranscriptFile } from "./codex-transcript.js";
import { parseCursorTranscriptFile } from "./cursor-transcript.js";

type TranscriptParser = (transcriptPath: string, repoRoot: string, repoSlug: string) => SessionSummary;

/**
 * The redacted summary of a Claude Code, Codex or Cursor transcript, told apart by its first record. Null for a missing
 * or unreadable file or any other format, which is not captured.
 */
export function parseTranscriptFile(file: string, repoRoot: string, repoSlug: string): SessionSummary | null {
  const parse = transcriptParser(file);
  return parse ? parse(file, repoRoot, repoSlug) : null;
}

/**
 * Every Claude Code record carries `sessionId` (or a `uuid`), a Codex rollout opens with `session_meta` and wraps each
 * record in `payload`, Cursor records carry `role`.
 */
function transcriptParser(file: string): TranscriptParser | null {
  let first: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(firstLine(file));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    first = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const has = (key: string) => typeof first[key] === "string";
  if (first.type === "session_meta" || (has("type") && typeof first.payload === "object" && first.payload !== null)) return parseCodexTranscriptFile;
  if (has("type") && ["sessionId", "uuid", "leafUuid", "messageId"].some(has)) return parseClaudeTranscriptFile;
  if (has("role") || Array.isArray(first.messages) || Array.isArray(first.conversation)) return parseCursorTranscriptFile;
  return null;
}

/** The first non-blank line, read no further than its end, since a transcript can run to many megabytes. */
function firstLine(file: string): string {
  const fd = fs.openSync(file, "r");
  try {
    const chunk = Buffer.alloc(64 * 1024);
    const decoder = new StringDecoder("utf8");
    let text = "";
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, null);
      text += n > 0 ? decoder.write(chunk.subarray(0, n)) : decoder.end();
      const start = text.search(/\S/);
      const end = start < 0 ? -1 : text.indexOf("\n", start);
      if (end >= 0) return text.slice(start, end);
      if (n === 0) return start < 0 ? "" : text.slice(start);
    }
  } finally {
    fs.closeSync(fd);
  }
}
