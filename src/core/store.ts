import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { SessionSummary, SessionSummarySchema } from "./schemas.js";
import { ContextConfig, getLocalHomeDir } from "./config.js";

/**
 * Plane 2 — Warm Episodic Storage Adapter.
 * LocalWarmStore is implemented for MVP; S3 / team-git adapters implement this exact contract.
 */
export interface WarmStorageAdapter {
  writeSummary(summary: SessionSummary): Promise<string>;
  listSummaries(limit?: number): Promise<SessionSummary[]>;
  pruneExpired(retentionDays: number, now?: Date): Promise<number>;
}

/**
 * Plane 1 — Hot Working Memory (Swarm Blackboard) Adapter contract.
 * Typed cleanly for Phase 4 multi-agent swarms without altering the JIT Router.
 */
export interface HotBlackboardNote {
  seq: number;
  id: string;
  swarmRun: string;
  author: string;
  paths: string[];
  kind: "claim" | "interface_change" | "pitfall" | "handoff";
  fact: string;
  evidenceCommit?: string;
  expiresAt: string;
  invalidatedBy?: string;
}

export interface HotBlackboardAdapter {
  publish(note: Omit<HotBlackboardNote, "seq" | "id">): Promise<HotBlackboardNote>;
  pullSince(paths: string[], sinceSeq?: number): Promise<{ notes: HotBlackboardNote[]; cursor: number }>;
  invalidate(noteId: string, byAuthor: string, reason: string): Promise<void>;
}

export class LocalWarmStore implements WarmStorageAdapter {
  readonly summariesDir: string;

  constructor(repoRoot: string, config?: ContextConfig) {
    const base = config?.storage.warm_path
      ? path.resolve(config.storage.warm_path)
      : path.join(getLocalHomeDir(repoRoot, config), "summaries");
    this.summariesDir = base;
  }

  async writeSummary(summary: SessionSummary): Promise<string> {
    const validated = SessionSummarySchema.parse(summary);
    fs.mkdirSync(this.summariesDir, { recursive: true });
    const hash = crypto
      .createHash("sha256")
      .update(`${validated.id}:${validated.date}`)
      .digest("hex")
      .slice(0, 10);
    const fileName = `${validated.date}_${hash}.json`;
    const fullPath = path.join(this.summariesDir, fileName);
    fs.writeFileSync(fullPath, JSON.stringify(validated, null, 2) + "\n", "utf8");
    return fullPath;
  }

  async listSummaries(limit = 100): Promise<SessionSummary[]> {
    if (!fs.existsSync(this.summariesDir)) return [];
    const files = fs
      .readdirSync(this.summariesDir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .reverse()
      .slice(0, limit);

    const out: SessionSummary[] = [];
    for (const file of files) {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(this.summariesDir, file), "utf8"));
        out.push(SessionSummarySchema.parse(raw));
      } catch {
        // Ignore corrupted partial files
      }
    }
    return out;
  }

  async pruneExpired(retentionDays: number, now: Date = new Date()): Promise<number> {
    if (!fs.existsSync(this.summariesDir)) return 0;
    const cutoff = now.getTime() - retentionDays * 86_400_000;
    let removed = 0;
    for (const file of fs.readdirSync(this.summariesDir)) {
      if (!file.endsWith(".json")) continue;
      const datePrefix = file.slice(0, 10);
      const ts = Date.parse(datePrefix);
      if (!Number.isNaN(ts) && ts < cutoff) {
        fs.unlinkSync(path.join(this.summariesDir, file));
        removed++;
      }
    }
    return removed;
  }
}

export class NoopHotBlackboard implements HotBlackboardAdapter {
  async publish(): Promise<HotBlackboardNote> {
    throw new Error("Hot Swarm Blackboard is disabled in v0.1 config (enable in Phase 4).");
  }
  async pullSince(): Promise<{ notes: HotBlackboardNote[]; cursor: number }> {
    return { notes: [], cursor: 0 };
  }
  async invalidate(): Promise<void> {
    // no-op
  }
}

/**
 * Hot blackboard as one append-only JSONL file shared by every agent of a swarm run.
 * A note's seq is its 1-based line number, so each reader keeps a cursor and nothing needs a lock.
 * `self` is this agent's author name: its own notes are never returned to it.
 */
export class FileHotBlackboard implements HotBlackboardAdapter {
  constructor(
    private readonly file: string,
    private readonly self?: string,
  ) {}

  private read(): Array<Partial<HotBlackboardNote> & { invalidates?: string }> {
    if (!fs.existsSync(this.file)) return [];
    return fs
      .readFileSync(this.file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return {}; // a torn line keeps its seq so cursors stay valid
        }
      });
  }

  async publish(note: Omit<HotBlackboardNote, "seq" | "id">): Promise<HotBlackboardNote> {
    const id = crypto.randomUUID();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, JSON.stringify({ ...note, id }) + "\n");
    return { ...note, id, seq: this.read().findIndex((n) => n.id === id) + 1 };
  }

  /**
   * Notes after `sinceSeq` from other authors, live and not invalidated. Empty `paths` means every path.
   * When an author posts multiple `interface_change` notes before a peer reads them, only the author's
   * latest `interface_change` note is returned so peers never thrash on superseded contracts.
   */
  async pullSince(paths: string[], sinceSeq = 0): Promise<{ notes: HotBlackboardNote[]; cursor: number }> {
    const all = this.read();
    const dead = new Set(all.map((n) => n.invalidates).filter(Boolean));
    const filtered = all
      .map((n, i) => ({ ...n, seq: i + 1 }) as HotBlackboardNote)
      .filter(
        (n) =>
          n.seq > sinceSeq &&
          Boolean(n.fact) &&
          n.author !== this.self &&
          !dead.has(n.id) &&
          Date.parse(n.expiresAt) > Date.now() &&
          (paths.length === 0 || n.paths.length === 0 || n.paths.some((p) => paths.includes(p))),
      );

    // Keep only the latest `interface_change` per author in this batch to avoid ping-pong on stale notes
    const latestInterfaceByAuthor = new Map<string, number>();
    for (const n of filtered) {
      if (n.kind === "interface_change") latestInterfaceByAuthor.set(n.author, n.seq);
    }
    const notes = filtered.filter(
      (n) => n.kind !== "interface_change" || latestInterfaceByAuthor.get(n.author) === n.seq,
    );

    return { notes, cursor: all.length };
  }

  async invalidate(noteId: string, byAuthor: string, reason: string): Promise<void> {
    fs.appendFileSync(this.file, JSON.stringify({ invalidates: noteId, author: byAuthor, reason }) + "\n");
  }
}
