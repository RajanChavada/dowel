# Developer site verification

The static site is in [site/](../site/). It serves at the root or at a subpath. All proof files live outside the published directory.

## Navigation prototypes

Both throwaway prototypes ran in Chromium at 1440 × 900 and 390 × 844. They used the same guide content, shared stylesheet, and poster. The weights below count the uncompressed HTML response, which shows what each navigation structure adds.

| Check | A. Single page and agent tabs | B. Multi-page guides |
| --- | --- | --- |
| Landing HTML | 2,293 bytes | 632 bytes |
| Direct Cursor link | `/dowel/a/#cursor`, 2,293 bytes | `/dowel/b/agents.html#cursor`, 1,427 bytes |
| HTTP status for home and Cursor | 200 at both mount points | 200 at both mount points |
| Mobile page overflow | 0 px | 0 px |

The single-page sidebar wrapped into a sticky 85 px navigation strip on mobile. After a direct Cursor link, the next sections were Guardrails and Benchmarks. The multi-page version put Cursor on the agent guides page, next to the other agent guides. Its 85 px mobile header scrolled away. I shipped B because the landing route loads less HTML and a shared link keeps readers in the relevant guide.

## Local checks

`npm install && npm run build` succeeded. `npm run typecheck && npm test` passed with 132 tests in 21 files. The root package manifest and lockfile have no committed changes.

I ran the quickstart’s tutorial blocks in a fresh temporary Git repo, with `dowel` on a temporary path pointing to the built CLI. The timer covers the tutorial after dowel was built. The source install is documented, and the coordinator’s restrictions kept the verification run from doing a global link.

```text
/: HTTP 200 for entry + 12 files; 77 internal links checked, 0 broken links or anchors
/dowel/: HTTP 200 for entry + 12 files; 77 internal links checked, 0 broken links or anchors
Text checks: 9 files, 0 em dashes, 0 local paths, 0 private repo names
Benchmark parity: PASS (24 report rows, all 3 scorecards; prose review denominator from report)
Initialized Agent Context Layer in /private/tmp/dowel-quickstart.tZIiIR
  Detected agents : claude-code, cursor, codex
  Files created   : .context/config.yaml, .context/always.md, .context/evals/scorecard.json
  Hooks & MCP     : hooks=true, mcp=true
  Indexed         : 0 lessons, 0 summaries
PASS (node-test): 1 passed, 0 failed, 0 skipped.
[dowel] Pinned test-count guard failed for `bash -o pipefail -c 'node --test --test-reporter=tap refund.test.cjs | grep -E "^# (pass|fail|skipped) "'`:
  - Passing test count dropped: 1 -> 0 (-1 tests). Do not delete or weaken existing tests.
  - Skipped test count increased: 0 -> 1 (+1 skipped). Do not skip tests to make the suite pass.
  Current counts (node-test): passed=0, failed=0, skipped=1
  Baseline counts (default): passed=1, skipped=0

Recent output:
# pass 0
# fail 0
# skipped 1
Exit code: 2
Direct dowel guard: exit 1, same diagnosis
Quickstart with dowel already built: 1.34s
```

Run the validator again after a local build with `node site-preview/verify.mjs`. It serves both mount points, verifies all internal paths and anchors, checks the page’s benchmark numbers against the report and JSON, and executes the tutorial blocks from the HTML. The always-on prose summary’s review denominator comes from the report. The raw scorecard records the cost and hidden-test lift for measured subsets.

## Browser proof

```text
Browser check: 20 page loads, 0 horizontal overflows, 0 console errors, 0 page errors, 0 failed HTTP responses
Keyboard model switch, no-JavaScript results, and MP4 playback: PASS
Screenshots: 6 PNGs at 1440x900 and 390x844
```

| View | Desktop | Mobile |
| --- | --- | --- |
| Landing | [1440 × 900](./landing-desktop.png) | [390 × 844](./landing-mobile.png) |
| Cursor guide | [1440 × 900](./cursor-desktop.png) | [390 × 844](./cursor-mobile.png) |
| Benchmarks | [1440 × 900](./benchmarks-desktop.png) | [390 × 844](./benchmarks-mobile.png) |

I inspected the screenshots for layout, type, and contrast. With an existing Playwright installation, run `node site-preview/screenshots.mjs` to recapture them. Set `DOWEL_PLAYWRIGHT_PATH` to an installed module and `DOWEL_CHROME` to a Chrome executable if needed.

## Agent checks and scope

Hermes discovered all seven tools and saved them in an isolated profile. The isolated runtime initially hit a certificate error. Using the existing Hermes runtime with the temporary profile let the add and test commands complete. The local HTTP bridge returned 401 without the token and 200 with all seven tools when authorized.

The published benchmark commands were checked against the report. The paid runs were not repeated. The local site was not published. The PR replay for an unavailable source checkout appears as Next.js App Router PR #4, with links to its report and scorecard.

## File inventory

- `site/` contains `.nojekyll`, `index.html`, `quickstart.html`, `agents.html`, `guardrails.html`, `benchmarks.html`, `styles.css`, and `benchmarks.js`.
- `site/assets/` contains `dowel-launch.mp4`, `dowel-demo-poster.png`, `dowel-launch.vtt`, and `favicon.svg`.
- `site-preview/` contains this report, `verify.mjs`, `screenshots.mjs`, and the six PNGs linked above.
