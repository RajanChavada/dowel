import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { SessionSummary, SessionSummarySchema } from "./schemas.js";
import { ContextConfig, getLocalHomeDir, getRepoSlug } from "./config.js";
import { redactSecrets } from "../capture/redact.js";

/**
 * Plane 2 — Warm Episodic Storage Adapter.
 * Implemented by LocalWarmStore, GitRepoWarmStore (shared team git repo), and S3WarmStore.
 */
export interface WarmStorageAdapter {
  writeSummary(summary: SessionSummary): Promise<string>;
  listSummaries(limit?: number): Promise<SessionSummary[]>;
  pruneExpired(retentionDays: number, now?: Date): Promise<number>;
  sync?(): Promise<{ pulled: number; pushed: number }>;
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

function assertStrictlyRedacted(summary: SessionSummary, config?: ContextConfig): SessionSummary {
  if (config?.redaction.mode === "strict_local_before_upload") {
    const serialized = JSON.stringify(summary);
    const check = redactSecrets(serialized);
    if (check.redactionCount > 0) {
      if (config.redaction.block_on_secret_match) {
        throw new Error(`Blocked upload: detected ${check.redactionCount} unredacted secret(s) in summary ${summary.id}.`);
      }
      const cleaned = JSON.parse(check.text) as SessionSummary;
      return SessionSummarySchema.parse({
        ...cleaned,
        redactionsApplied: (cleaned.redactionsApplied ?? 0) + check.redactionCount,
      });
    }
  }
  return summary;
}

/**
 * Shared Team Warm Store backed by a dedicated Git repository (zero middleware, zero vector DB).
 * `config.storage.warm_path` may be a local git checkout path or a git remote URL (cloned under `~/.context/<repo>/warm-git`).
 */
export class GitRepoWarmStore implements WarmStorageAdapter {
  readonly repoDir: string;
  readonly summariesDir: string;
  private readonly remoteUrl?: string;
  private readonly config?: ContextConfig;

  constructor(repoRoot: string, config?: ContextConfig) {
    this.config = config;
    const warmPath = config?.storage.warm_path?.trim();
    if (!warmPath) {
      throw new Error("storage.warm_adapter='git_repo' requires storage.warm_path (local git dir or remote git URL).");
    }
    const isRemote = /^(?:https?:\/\/|git@|ssh:\/\/|file:\/\/)/.test(warmPath) || warmPath.endsWith(".git");
    if (isRemote && !fs.existsSync(path.join(warmPath, ".git"))) {
      this.remoteUrl = warmPath;
      this.repoDir = path.join(getLocalHomeDir(repoRoot, config), "warm-git");
    } else {
      this.repoDir = path.resolve(warmPath);
    }
    const slug = getRepoSlug(repoRoot, config?.repo);
    this.summariesDir = path.join(this.repoDir, slug, "summaries");
  }

  private git(args: string[], allowFail = false): string {
    const res = spawnSync("git", ["-c", "user.name=ctx-sync", "-c", "user.email=ctx@local", ...args], {
      cwd: this.repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (res.status !== 0 && !allowFail) {
      throw new Error(`git ${args.join(" ")} failed: ${(res.stderr || res.stdout || "").trim()}`);
    }
    return (res.stdout ?? "").trim();
  }

  private ensureRepo(): void {
    if (fs.existsSync(path.join(this.repoDir, ".git"))) return;
    fs.mkdirSync(path.dirname(this.repoDir), { recursive: true });
    if (this.remoteUrl) {
      execFileSync("git", ["clone", "--quiet", this.remoteUrl, this.repoDir], { stdio: "pipe" });
    } else {
      fs.mkdirSync(this.repoDir, { recursive: true });
      this.git(["init", "-q", "-b", "main"]);
    }
  }

  async writeSummary(summary: SessionSummary): Promise<string> {
    this.ensureRepo();
    const safe = assertStrictlyRedacted(SessionSummarySchema.parse(summary), this.config);
    fs.mkdirSync(this.summariesDir, { recursive: true });
    const hash = crypto
      .createHash("sha256")
      .update(`${safe.id}:${safe.date}`)
      .digest("hex")
      .slice(0, 10);
    const fullPath = path.join(this.summariesDir, `${safe.date}_${hash}.json`);
    fs.writeFileSync(fullPath, JSON.stringify(safe, null, 2) + "\n", "utf8");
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
        out.push(SessionSummarySchema.parse(JSON.parse(fs.readFileSync(path.join(this.summariesDir, file), "utf8"))));
      } catch {
        // skip corrupted entries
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
      const ts = Date.parse(file.slice(0, 10));
      if (!Number.isNaN(ts) && ts < cutoff) {
        fs.unlinkSync(path.join(this.summariesDir, file));
        removed++;
      }
    }
    return removed;
  }

  async sync(): Promise<{ pulled: number; pushed: number }> {
    this.ensureRepo();
    const beforeCount = fs.existsSync(this.summariesDir)
      ? fs.readdirSync(this.summariesDir).filter((f) => f.endsWith(".json")).length
      : 0;

    const hasOrigin = this.git(["remote"], true).split("\n").includes("origin");
    if (hasOrigin) {
      this.git(["pull", "--rebase", "--autostash", "--quiet", "origin"], true);
    }
    const afterPull = fs.existsSync(this.summariesDir)
      ? fs.readdirSync(this.summariesDir).filter((f) => f.endsWith(".json")).length
      : 0;
    const pulled = Math.max(0, afterPull - beforeCount);

    const status = this.git(["status", "--porcelain"]);
    let pushed = 0;
    if (status.length > 0) {
      pushed = status.split("\n").filter(Boolean).length;
      this.git(["add", "-A"]);
      this.git(["commit", "-q", "-m", `ctx: sync ${pushed} redacted warm summary file(s)`]);
      if (hasOrigin) {
        const branch = this.git(["rev-parse", "--abbrev-ref", "HEAD"]) || "main";
        this.git(["push", "-q", "-u", "origin", branch]);
      }
    }

    return { pulled, pushed };
  }
}

/**
 * Shared Team Warm Store backed by S3 / R2 (`s3://bucket/prefix`).
 * Enforces local secret redaction before upload and syncs via the `aws` CLI (or injectable runner for tests).
 */
export class S3WarmStore implements WarmStorageAdapter {
  private readonly local: LocalWarmStore;
  readonly s3Uri: string;
  private readonly config?: ContextConfig;
  private readonly execSyncCmd: (args: string[]) => { status: number | null; stdout: string; stderr: string };

  constructor(
    repoRoot: string,
    config?: ContextConfig,
    runner?: (args: string[]) => { status: number | null; stdout: string; stderr: string },
  ) {
    this.config = config;
    const warmPath = config?.storage.warm_path?.trim();
    if (!warmPath || !warmPath.startsWith("s3://")) {
      throw new Error("storage.warm_adapter='s3' requires storage.warm_path starting with 's3://'.");
    }
    const slug = getRepoSlug(repoRoot, config?.repo);
    this.s3Uri = `${warmPath.replace(/\/+$/, "")}/${slug}/summaries/`;
    this.local = new LocalWarmStore(repoRoot, {
      ...(config ?? ({} as ContextConfig)),
      storage: { ...(config?.storage ?? { warm_adapter: "local", retention_days: 30, hot_blackboard: { enabled: false, adapter: "sqlite", default_ttl_minutes: 180 } }), warm_path: undefined },
    });
    this.execSyncCmd =
      runner ??
      ((args) => {
        const res = spawnSync("aws", args, { encoding: "utf8" });
        return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
      });
  }

  async writeSummary(summary: SessionSummary): Promise<string> {
    const safe = assertStrictlyRedacted(SessionSummarySchema.parse(summary), this.config);
    return this.local.writeSummary(safe);
  }

  async listSummaries(limit = 100): Promise<SessionSummary[]> {
    return this.local.listSummaries(limit);
  }

  async pruneExpired(retentionDays: number, now?: Date): Promise<number> {
    return this.local.pruneExpired(retentionDays, now);
  }

  async sync(): Promise<{ pulled: number; pushed: number }> {
    fs.mkdirSync(this.local.summariesDir, { recursive: true });
    const pull = this.execSyncCmd(["s3", "sync", this.s3Uri, this.local.summariesDir, "--only-show-errors"]);
    if (pull.status !== 0) {
      throw new Error(`S3 pull failed (${this.s3Uri}): ${pull.stderr || pull.stdout}`);
    }
    const push = this.execSyncCmd(["s3", "sync", this.local.summariesDir, this.s3Uri, "--only-show-errors"]);
    if (push.status !== 0) {
      throw new Error(`S3 push failed (${this.s3Uri}): ${push.stderr || push.stdout}`);
    }
    const pulled = (pull.stdout.match(/download:/g) ?? []).length;
    const pushed = (push.stdout.match(/upload:/g) ?? []).length;
    return { pulled, pushed };
  }
}

export function createWarmStore(repoRoot: string, config: ContextConfig): WarmStorageAdapter {
  if (config.storage.warm_adapter === "git_repo") return new GitRepoWarmStore(repoRoot, config);
  if (config.storage.warm_adapter === "s3") return new S3WarmStore(repoRoot, config);
  return new LocalWarmStore(repoRoot, config);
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
