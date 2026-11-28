import { execFileSync } from "node:child_process";
import { redactSecrets } from "./redact.js";

export interface MinedReviewComment {
  id: string;
  path: string;
  body: string;
  author: string;
  createdAt: string;
}

export interface MinedPr {
  number: number;
  title: string;
  body: string;
  mergedAt: string;
  baseSha: string;
  headSha: string;
  mergeCommitSha: string;
  firstCommitSha?: string;
  changedFiles: string[];
  testFiles: string[];
  reviewComments: MinedReviewComment[];
  wasReverted: boolean;
}

export function isTestFilePath(filePath: string): boolean {
  return /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(filePath);
}

/**
 * Mines merged PRs from GitHub REST API (works on public repos without auth,
 * or with GITHUB_TOKEN for higher rate limits).
 */
export async function mineGithubPrs(
  ownerRepo: string,
  options: { limit?: number; token?: string; mergedBefore?: string } = {},
): Promise<MinedPr[]> {
  const limit = options.limit ?? 30;
  // Hard temporal bound: PRs merged at/after it, and comments created at/after it, are dropped
  // before anything else about them is fetched or returned.
  const mergedBefore = options.mergedBefore ? Date.parse(options.mergedBefore) : Number.POSITIVE_INFINITY;
  if (Number.isNaN(mergedBefore)) {
    throw new Error(`Invalid mergedBefore date: ${options.mergedBefore}`);
  }
  const token = options.token ?? process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "agent-context-layer-ctx",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const fetchJson = async <T>(url: string): Promise<T> => {
    const res = await fetch(url, { headers });
    if (!res.ok) {
      throw new Error(`GitHub API ${res.status} for ${url}: ${await res.text()}`);
    }
    return (await res.json()) as T;
  };

  interface GhPull {
    number: number;
    title: string;
    body: string | null;
    merged_at: string | null;
    merge_commit_sha: string | null;
    base: { sha: string };
    head: { sha: string };
  }

  // Newest-created first, paginated until `limit` eligible PRs are collected.
  // ponytail: scans at most 50 pages (5000 closed PRs); raise the cap for older cutoffs on bigger repos.
  const eligible: GhPull[] = [];
  for (let page = 1; eligible.length < limit && page <= 50; page++) {
    const pulls = await fetchJson<GhPull[]>(
      `https://api.github.com/repos/${ownerRepo}/pulls?state=closed&sort=created&direction=desc&per_page=100&page=${page}`,
    );
    eligible.push(
      ...pulls.filter((p) => p.merged_at && p.merge_commit_sha && Date.parse(p.merged_at) < mergedBefore),
    );
    if (pulls.length < 100) break;
  }

  const merged = eligible
    .sort((a, b) => Date.parse(a.merged_at!) - Date.parse(b.merged_at!))
    .slice(-limit);

  const revertTitles = new Set(
    merged
      .filter((p) => /^revert\b/i.test(p.title))
      .map((p) => p.title.toLowerCase()),
  );

  const results: MinedPr[] = [];
  for (const pr of merged) {
    const [files, comments, commits] = await Promise.all([
      fetchJson<Array<{ filename: string }>>(
        `https://api.github.com/repos/${ownerRepo}/pulls/${pr.number}/files?per_page=100`,
      ),
      fetchJson<Array<{ id: number; path: string; body: string; user?: { login?: string }; created_at: string }>>(
        `https://api.github.com/repos/${ownerRepo}/pulls/${pr.number}/comments?per_page=100`,
      ),
      fetchJson<Array<{ sha: string }>>(
        `https://api.github.com/repos/${ownerRepo}/pulls/${pr.number}/commits?per_page=100`,
      ),
    ]);

    const changedFiles = files.map((f) => f.filename);
    const testFiles = changedFiles.filter(isTestFilePath);
    const cleanBody = redactSecrets(pr.body ?? "").text;

    const reviewComments: MinedReviewComment[] = comments
      .filter((c) => Date.parse(c.created_at) < mergedBefore)
      .map((c) => ({
        id: String(c.id),
        path: c.path,
        body: redactSecrets(c.body).text,
        author: c.user?.login ?? "reviewer",
        createdAt: c.created_at,
      }));

    const wasReverted = [...revertTitles].some(
      (rt) => rt.includes(`#${pr.number}`) || rt.includes(pr.title.toLowerCase().slice(0, 30)),
    );

    results.push({
      number: pr.number,
      title: pr.title,
      body: cleanBody,
      mergedAt: pr.merged_at!,
      baseSha: pr.base.sha,
      headSha: pr.head.sha,
      mergeCommitSha: pr.merge_commit_sha!,
      firstCommitSha: commits[0]?.sha,
      changedFiles,
      testFiles,
      reviewComments,
      wasReverted,
    });
  }

  return results;
}

/**
 * Offline / local git commit miner: builds MinedPr-like historical commit records
 * directly from local `git log` so Stage A backtesting works without any network calls.
 */
export function mineLocalGitCommits(repoRoot: string, limit = 60): MinedPr[] {
  const logOut = execFileSync(
    "git",
    ["log", "--reverse", "-n", String(limit), "--pretty=format:%H%x1f%P%x1f%aI%x1f%s%x1f%b%x1e"],
    { cwd: repoRoot, encoding: "utf8" },
  );

  const records = logOut.split("\x1e").map((r) => r.trim()).filter(Boolean);
  const parsed: MinedPr[] = records.map((rec, idx) => {
    const [sha, parents, date, subject, body = ""] = rec.split("\x1f");
    const parentSha = (parents ?? "").split(" ")[0] || sha;
    const filesOut = execFileSync(
      "git",
      ["diff-tree", "--no-commit-id", "--name-only", "-r", sha],
      { cwd: repoRoot, encoding: "utf8" },
    );
    const changedFiles = filesOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    return {
      number: idx + 1,
      title: subject ?? "",
      body: redactSecrets(body).text,
      mergedAt: date ?? new Date().toISOString(),
      baseSha: parentSha,
      headSha: sha,
      mergeCommitSha: sha,
      firstCommitSha: sha,
      changedFiles,
      testFiles: changedFiles.filter(isTestFilePath),
      reviewComments: [],
      wasReverted: false,
    };
  });

  // Mark commits that are explicitly reverted by a later commit in the history
  for (let i = 0; i < parsed.length; i++) {
    const later = parsed.slice(i + 1);
    const shaShort = parsed[i].headSha.slice(0, 7);
    const titleLower = parsed[i].title.toLowerCase();
    parsed[i].wasReverted = later.some(
      (c) =>
        /^revert\b/i.test(c.title) &&
        (c.body.includes(shaShort) || (titleLower.length > 6 && c.title.toLowerCase().includes(titleLower))),
    );
  }

  return parsed;
}
