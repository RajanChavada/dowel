import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import picomatch from "picomatch";
import { ContextConfig, getLocalHomeDir } from "./config.js";
import { Lesson, SessionSummary } from "./schemas.js";
import { isLessonExpired, loadAllLessons } from "./lessons.js";
import { createWarmStore, LocalWarmStore } from "./store.js";

export interface IndexedLessonRow {
  id: string;
  kind: string;
  scope_json: string;
  recurrence: number;
  status: string;
  enforced_by: string | null;
  expires: string;
  rule: string;
  why: string;
  exemplar: string | null;
  estimated_tokens: number;
  file_path: string;
}

export interface HistoryMatch {
  id: string;
  date: string;
  branch: string | null;
  agent: string;
  summary: string;
  touchedPaths: string[];
  corrections: string[];
  signals: unknown[];
}

export class ContextIndexDb {
  readonly dbPath: string;
  private db: DatabaseSync;

  constructor(repoRoot: string, config?: ContextConfig) {
    const localDir = getLocalHomeDir(repoRoot, config);
    fs.mkdirSync(localDir, { recursive: true });
    this.dbPath = path.join(localDir, "index.sqlite");
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS lessons (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        scope_json TEXT NOT NULL,
        recurrence INTEGER NOT NULL,
        status TEXT NOT NULL,
        enforced_by TEXT,
        expires TEXT NOT NULL,
        rule TEXT NOT NULL,
        why TEXT NOT NULL,
        exemplar TEXT,
        estimated_tokens INTEGER NOT NULL,
        file_path TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS summaries (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        branch TEXT,
        agent TEXT NOT NULL,
        summary TEXT NOT NULL,
        touched_paths_json TEXT NOT NULL,
        corrections_json TEXT NOT NULL,
        signals_json TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS summaries_fts USING fts5(
        id UNINDEXED,
        date,
        summary,
        touched_paths,
        corrections
      );
    `);
  }

  rebuildLessons(lessons: Lesson[]): number {
    this.db.exec("DELETE FROM lessons;");
    const stmt = this.db.prepare(`
      INSERT INTO lessons (
        id, kind, scope_json, recurrence, status, enforced_by,
        expires, rule, why, exemplar, estimated_tokens, file_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const l of lessons) {
      stmt.run(
        l.id,
        l.kind,
        JSON.stringify(l.scope),
        l.recurrence,
        l.status,
        l.enforced_by ?? null,
        l.expires,
        l.rule,
        l.why,
        l.exemplar ?? null,
        l.estimatedTokens,
        l.filePath,
      );
    }
    return lessons.length;
  }

  rebuildSummaries(summaries: SessionSummary[]): number {
    this.db.exec("DELETE FROM summaries; DELETE FROM summaries_fts;");
    const ins = this.db.prepare(`
      INSERT INTO summaries (
        id, date, branch, agent, summary, touched_paths_json, corrections_json, signals_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insFts = this.db.prepare(`
      INSERT INTO summaries_fts (id, date, summary, touched_paths, corrections)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const s of summaries) {
      ins.run(
        s.id,
        s.date,
        s.branch ?? null,
        s.agent,
        s.summary,
        JSON.stringify(s.touchedPaths),
        JSON.stringify(s.corrections),
        JSON.stringify(s.signals),
      );
      insFts.run(
        s.id,
        s.date,
        s.summary,
        s.touchedPaths.join(" "),
        s.corrections.join(" "),
      );
    }
    return summaries.length;
  }

  async syncFromDisk(repoRoot: string, config?: ContextConfig): Promise<{ lessons: number; summaries: number }> {
    const lessons = loadAllLessons(repoRoot);
    const warm = config ? createWarmStore(repoRoot, config) : new LocalWarmStore(repoRoot, config);
    const summaries = await warm.listSummaries(500);
    return {
      lessons: this.rebuildLessons(lessons),
      summaries: this.rebuildSummaries(summaries),
    };
  }

  matchLessonsForPaths(targetPaths: string[], now: Date = new Date()): IndexedLessonRow[] {
    if (targetPaths.length === 0) return [];
    const normalized = targetPaths.map((p) => p.replace(/\\/g, "/").replace(/^\.\//, ""));
    const rows = this.db
      .prepare("SELECT * FROM lessons WHERE status != 'expired' ORDER BY recurrence DESC, id ASC")
      .all() as unknown as IndexedLessonRow[];

    const matched: IndexedLessonRow[] = [];
    for (const row of rows) {
      const exp = Date.parse(row.expires);
      if (!Number.isNaN(exp) && exp < now.getTime()) continue;
      const globs = JSON.parse(row.scope_json) as string[];
      const isMatch = picomatch(globs, { dot: true });
      if (normalized.some((p) => isMatch(p))) {
        matched.push(row);
      }
    }
    return matched;
  }

  searchHistory(query: string, limit = 10): HistoryMatch[] {
    const trimmed = query.trim();
    let rows: Array<{
      id: string;
      date: string;
      branch: string | null;
      agent: string;
      summary: string;
      touched_paths_json: string;
      corrections_json: string;
      signals_json: string;
    }>;

    if (!trimmed) {
      rows = this.db
        .prepare("SELECT * FROM summaries ORDER BY date DESC, id DESC LIMIT ?")
        .all(limit) as typeof rows;
    } else {
      const ftsQuery = trimmed
        .split(/\s+/)
        .filter(Boolean)
        .map((tok) => `"${tok.replace(/"/g, "")}"*`)
        .join(" OR ");
      rows = this.db
        .prepare(`
          SELECT s.*
          FROM summaries_fts f
          JOIN summaries s ON s.id = f.id
          WHERE summaries_fts MATCH ?
          ORDER BY bm25(summaries_fts), s.date DESC
          LIMIT ?
        `)
        .all(ftsQuery, limit) as typeof rows;
    }

    return rows.map((r) => ({
      id: r.id,
      date: r.date,
      branch: r.branch,
      agent: r.agent,
      summary: r.summary,
      touchedPaths: JSON.parse(r.touched_paths_json) as string[],
      corrections: JSON.parse(r.corrections_json) as string[],
      signals: JSON.parse(r.signals_json) as unknown[],
    }));
  }

  getStats(): { lessons: number; activeLessons: number; promotedLessons: number; summaries: number } {
    const l = this.db.prepare("SELECT COUNT(*) as c FROM lessons").get() as { c: number };
    const a = this.db.prepare("SELECT COUNT(*) as c FROM lessons WHERE status = 'active'").get() as { c: number };
    const p = this.db.prepare("SELECT COUNT(*) as c FROM lessons WHERE status = 'promoted'").get() as { c: number };
    const s = this.db.prepare("SELECT COUNT(*) as c FROM summaries").get() as { c: number };
    return { lessons: l.c, activeLessons: a.c, promotedLessons: p.c, summaries: s.c };
  }

  close(): void {
    this.db.close();
  }
}

export function listExpiredLessons(repoRoot: string, now: Date = new Date()): Lesson[] {
  return loadAllLessons(repoRoot).filter((l) => isLessonExpired(l, now));
}
