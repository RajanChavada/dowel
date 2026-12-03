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

## Local checks for v0.1.2

The branch was rebased onto `cb1b96d`. `npm run build` and `npm run typecheck && npm test` passed with 133 tests in 21 files. The site commits change no root dependencies.

I installed the published tarball into a temporary npm prefix and confirmed that `dowel --version` printed `0.1.2`. The first download failed certificate validation. Using Node's system certificate store for the install command resolved it.

```bash
prefix=$(mktemp -d /tmp/dowel-site-release.XXXXXX)
NODE_USE_SYSTEM_CA=1 npm install --prefix "$prefix" --global=false https://github.com/RajanChavada/dowel/releases/download/v0.1.2/rajanc-dowel-0.1.2.tgz
"$prefix/node_modules/.bin/dowel" --version
DOWEL_BIN="$prefix/node_modules/.bin/dowel" node site-preview/verify.mjs
```

I ran the tutorial blocks in a fresh temporary Git repo. The timer covers the tutorial after installation. This is the verifier's output.

```text
/: HTTP 200 for entry + 12 files; 77 internal links checked, 0 broken links or anchors
/dowel/: HTTP 200 for entry + 12 files; 77 internal links checked, 0 broken links or anchors
Text checks: 9 files, 0 em dashes, 0 local paths, 0 private repo names
Benchmark parity: PASS (24 report rows, all 3 scorecards; prose review denominator from report)
Initialized dowel in /private/tmp/dowel-quickstart.We4GGH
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
Quickstart with dowel already installed: 1.35s
```

The verifier serves both mount points, checks internal paths and anchors, compares the benchmark numbers with the report and scorecards, and runs the commands from the quickstart HTML. It uses the local build if you leave `DOWEL_BIN` unset. The always-on prose summary's review denominator comes from the report. The raw scorecard records the cost and lift for measured subsets.

I also ran `dowel init --ci` in a separate throwaway repo. The release generated `dowel` hooks, the `dowel` MCP key in `.mcp.json` and `.cursor/mcp.json`, and `.github/workflows/dowel-gate.yml`. The generated workflow contains the release install command and `dowel check`. It includes `dowel guard` because the repo had a pinned test command.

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
