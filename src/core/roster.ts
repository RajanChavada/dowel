import fs from "node:fs";
import path from "node:path";
import { safeFileStem, writeFileAtomic } from "./files.js";

/** Who is in a swarm run and which paths each agent owns. $CTX_SWARM_ROSTER names the JSON file. */
export interface SwarmRoster {
  agents: Record<string, { owns: string[] }>;
}

/** One file per agent in `roster.d/` beside the roster path, so concurrent joins never overwrite each other. */
interface RosterEntry {
  agent: string;
  owns: string[];
  joinedAt: string;
}

/** `roster.json` as dowel writes it: a snapshot of `roster.d/` for readers of the file, never read back. */
interface DerivedRoster extends SwarmRoster {
  _derived: true;
}

const ROSTER_DIR = "roster.d";

const isRosterEntry = (e: unknown): e is RosterEntry => {
  const entry = e as Partial<RosterEntry> | null;
  return (
    typeof entry?.agent === "string" &&
    typeof entry.joinedAt === "string" &&
    Array.isArray(entry.owns) &&
    entry.owns.every((p) => typeof p === "string")
  );
};

export function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The roster at `rosterPath`: every `roster.d/` entry over a hand-written or legacy `roster.json`.
 * An agent listed in both keeps its `roster.d` entry. A `roster.json` dowel derived is ignored,
 * so removing an entry file removes that agent.
 */
export function readRoster(rosterPath: string): SwarmRoster {
  // no prototype: an agent named "__proto__" or "constructor" is an ordinary key
  const agents: SwarmRoster["agents"] = Object.create(null);
  const file = readJson(rosterPath) as Partial<DerivedRoster> | null;
  if (!file?._derived) {
    for (const [agent, entry] of Object.entries(file?.agents ?? {})) {
      if (Array.isArray(entry?.owns)) agents[agent] = { owns: entry.owns };
    }
  }
  const dir = path.join(path.dirname(rosterPath), ROSTER_DIR);
  const entries = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((name) => name.endsWith(".json"))
    .map((name) => readJson(path.join(dir, name)))
    .filter(isRosterEntry)
    .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt) || a.agent.localeCompare(b.agent));
  for (const e of entries) agents[e.agent] = { owns: e.owns };
  return { agents };
}

/**
 * Adds `agent` by writing only its own entry. A missing or derived `roster.json` is then replaced by a fresh
 * snapshot, which a racing join can leave one agent behind; a hand-written one is left as written.
 */
export function joinRoster(rosterPath: string, agent: string, owns: string[]): void {
  const dir = path.join(path.dirname(rosterPath), ROSTER_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const entry: RosterEntry = { agent, owns, joinedAt: new Date().toISOString() };
  writeFileAtomic(path.join(dir, `${safeFileStem(agent)}.json`), JSON.stringify(entry, null, 2) + "\n");
  if (fs.existsSync(rosterPath) && (readJson(rosterPath) as Partial<DerivedRoster> | null)?._derived !== true) return;
  const snapshot: DerivedRoster = { ...readRoster(rosterPath), _derived: true };
  writeFileAtomic(rosterPath, JSON.stringify(snapshot, null, 2) + "\n");
}

/** A repo-relative posix path with no leading `./`. */
export const normalizeRel = (file: string): string => file.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");

/** `owned` covers itself and what sits under it as a path segment: `src/api` owns `src/api/x.ts`, not `src/api-client.ts`. */
export function ownsPath(owned: string, file: string): boolean {
  const dir = normalizeRel(owned).replace(/\/+$/, "");
  if (dir === "" || dir === ".") return true;
  const rel = normalizeRel(file);
  return rel === dir || rel.startsWith(dir + "/");
}

export function ownerOf(roster: SwarmRoster, file: string): string | null {
  const hit = Object.entries(roster.agents).find(([, a]) => a.owns.some((p) => ownsPath(p, file)));
  return hit ? hit[0] : null;
}
