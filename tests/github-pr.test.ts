import { describe, it, expect, afterEach, vi } from "vitest";
import { mineGithubPrs } from "../src/capture/github-pr.js";

const CUTOFF = "2026-02-01T00:00:00Z";

/** A fake GitHub API: five closed PRs around the cutoff. Records every URL that is requested. */
function stubGithub(titles: Record<number, string> = {}): string[] {
  const pull = (number: number, merged_at: string | null) => ({
    number,
    title: titles[number] ?? `PR ${number}`,
    body: `body ${number}`,
    merged_at,
    merge_commit_sha: merged_at ? `sha${number}` : null,
    base: { sha: `base${number}` },
    head: { sha: `head${number}` },
  });
  const pulls = [
    pull(5, "2026-03-01T10:00:00Z"),
    pull(4, CUTOFF),
    pull(3, null),
    pull(2, "2026-01-31T23:59:59Z"),
    pull(1, "2025-12-01T10:00:00Z"),
  ];
  const comments: Record<string, unknown[]> = {
    "2": [
      { id: 21, path: "src/a.ts", body: "review during H1", user: { login: "rev" }, created_at: "2026-01-30T00:00:00Z" },
      { id: 22, path: "src/a.ts", body: "follow-up written in H2", user: { login: "rev" }, created_at: "2026-02-10T00:00:00Z" },
    ],
  };

  const requested: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    requested.push(url);
    const perPr = /\/pulls\/(\d+)\/(files|comments|commits)/.exec(url);
    const json = !perPr
      ? pulls
      : perPr[2] === "files"
        ? [{ filename: "src/a.ts" }, { filename: "src/a.test.ts" }]
        : perPr[2] === "comments"
          ? (comments[perPr[1]] ?? [])
          : [{ sha: `first${perPr[1]}` }];
    return { ok: true, status: 200, json: async () => json, text: async () => "" };
  });
  return requested;
}

describe("mineGithubPrs temporal bound", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns only PRs merged strictly before mergedBefore", async () => {
    stubGithub();

    const prs = await mineGithubPrs("acme/demo", { token: "t", mergedBefore: CUTOFF });

    expect(prs.map((p) => p.number)).toEqual([1, 2]);
  });

  it("never requests files, comments or commits of a PR merged at or after the bound", async () => {
    const requested = stubGithub();

    await mineGithubPrs("acme/demo", { token: "t", mergedBefore: CUTOFF });

    expect(requested.filter((u) => /\/pulls\/[345]\//.test(u))).toEqual([]);
    expect(requested.some((u) => u.includes("/pulls/2/files"))).toBe(true);
  });

  it("drops review comments written at or after the bound on an eligible PR", async () => {
    stubGithub();

    const prs = await mineGithubPrs("acme/demo", { token: "t", mergedBefore: CUTOFF });

    expect(prs.find((p) => p.number === 2)!.reviewComments.map((c) => c.body)).toEqual(["review during H1"]);
  });

  it("keeps later PRs when no bound is given, so the filter is what excludes them", async () => {
    stubGithub();

    const prs = await mineGithubPrs("acme/demo", { token: "t" });

    expect(prs.map((p) => p.number)).toEqual([1, 2, 4, 5]);
  });

  it("rejects an unparseable bound instead of mining everything", async () => {
    stubGithub();

    await expect(mineGithubPrs("acme/demo", { token: "t", mergedBefore: "next tuesday" })).rejects.toThrow(/Invalid mergedBefore/);
  });

  // KNOWN BUG in src/capture/github-pr.ts:123 (owner: Agent 2): states the correct behaviour and fails today.
  it.fails("KNOWN BUG github-pr.ts:123: a short PR title is not marked reverted by an unrelated revert", async () => {
    stubGithub({ 1: "Fix", 2: 'Revert "Fix flaky retry test"' });

    const prs = await mineGithubPrs("acme/demo", { token: "t", mergedBefore: CUTOFF });

    expect(prs.find((p) => p.number === 1)!.wasReverted).toBe(false);
  });
});
