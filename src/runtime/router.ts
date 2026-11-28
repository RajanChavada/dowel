import fs from "node:fs";
import path from "node:path";
import { ContextConfig } from "../core/config.js";
import { ContextIndexDb, IndexedLessonRow } from "../core/index-db.js";
import { getAlwaysPath } from "../core/lessons.js";
import { estimateTokens } from "../core/schemas.js";
import { HotBlackboardAdapter, HotBlackboardNote, NoopHotBlackboard } from "../core/store.js";

export interface AssembledContext {
  alwaysOn: string;
  matchedLessons: IndexedLessonRow[];
  hotNotes: HotBlackboardNote[];
  formattedText: string;
  totalEstimatedTokens: number;
  budgetTokens: number;
}

export async function assembleJitContext(options: {
  repoRoot: string;
  config: ContextConfig;
  paths: string[];
  includeAlways?: boolean;
  tokenBudget?: number;
  blackboard?: HotBlackboardAdapter;
  sinceSeq?: number;
  /** Lessons already delivered in this session: skipped so they are not injected (and paid for) twice. */
  excludeLessonIds?: ReadonlySet<string>;
}): Promise<AssembledContext> {
  const { repoRoot, config, paths } = options;
  const budgetTokens = options.tokenBudget ?? config.budgets.jit_injection_max_tokens;
  const includeAlways = options.includeAlways ?? false;
  const blackboard = options.blackboard ?? new NoopHotBlackboard();

  const relPaths = paths.map((p) =>
    (path.isAbsolute(p) ? path.relative(repoRoot, p) : p).replace(/\\/g, "/").replace(/^\.\//, ""),
  );

  let alwaysOn = "";
  let usedTokens = 0;
  if (includeAlways) {
    const alwaysPath = getAlwaysPath(repoRoot);
    if (fs.existsSync(alwaysPath)) {
      const raw = fs.readFileSync(alwaysPath, "utf8").trim();
      const maxChars = config.budgets.always_loaded_max_tokens * 4;
      alwaysOn = raw.length > maxChars ? raw.slice(0, maxChars) + "\n..." : raw;
      usedTokens += estimateTokens(alwaysOn);
    }
  }

  const db = new ContextIndexDb(repoRoot, config);
  let candidates: IndexedLessonRow[];
  try {
    candidates = db.matchLessonsForPaths(relPaths).filter((l) => !options.excludeLessonIds?.has(l.id));
  } finally {
    db.close();
  }

  const matchedLessons: IndexedLessonRow[] = [];
  const lines: string[] = [];

  if (alwaysOn) {
    lines.push(alwaysOn);
  }

  const { notes: hotNotes } = await blackboard.pullSince(relPaths, options.sinceSeq);
  for (const n of hotNotes) {
    const line = `[swarm-hot:${n.kind} by ${n.author}] ${n.fact}`;
    const tok = estimateTokens(line);
    if (usedTokens + tok <= budgetTokens) {
      usedTokens += tok;
      lines.push(line);
    }
  }

  for (const l of candidates.slice(0, config.budgets.max_active_lessons_per_path)) {
    const tag = l.enforced_by ? `${l.kind}, enforced` : l.kind;
    const entry = [
      `- [${tag}] (${l.id}) ${l.rule}`,
      l.exemplar ? `  Exemplar: ${l.exemplar}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    const tok = estimateTokens(entry);
    if (usedTokens + tok > budgetTokens) break;
    usedTokens += tok;
    matchedLessons.push(l);
    lines.push(entry);
  }

  const formattedText = lines.length > 0
    ? `[context-layer: matched ${matchedLessons.length} lesson(s) for ${relPaths.join(", ")}]\n${lines.join("\n")}`
    : "";

  return {
    alwaysOn,
    matchedLessons,
    hotNotes,
    formattedText,
    totalEstimatedTokens: usedTokens,
    budgetTokens,
  };
}
