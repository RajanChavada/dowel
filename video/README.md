# dowel launch film

30 seconds, 1920x1080, 60fps, H.264 (`libx264`), `yuv420p` (bt709, TV range), AAC audio.
Built with Remotion 4.0.548.

It demonstrates one feature, the shadow-merge seam check, and everything the terminal
prints in it was captured from a real run.

This folder is a private package of its own. The npm package's `files` list does not
include `video/`, so nothing here is published.

## Commands

```bash
npm run build                           # in the repo root: the capture runs dist/cli/index.js
node video/scripts/capture-demo.mjs     # re-record src/data/captured-demo.json
cd video
npm install
npm run studio          # preview
npm run render          # writes out/dowel-launch.mp4
npm run stills          # one PNG per beat cut from the MP4, each also at 540px phone width, in out/stills
npm run qa -- 2 13      # single frames at given seconds, without a full render
npm run sfx             # regenerate the Foley WAVs in public/sfx
npm run social          # render the three social cards into out/social (see below)
```

No route to Google Fonts (CI, a sandbox)? Prefix any command with `REMOTION_FONTS=local`
to use the identical font files bundled in `public/fonts`.

The film draws the scene seven times per frame for motion blur, so a render takes a few
minutes. `npm run render:chunks` renders four 450-frame chunks and joins them, for
anywhere a single long render would hit a time limit.

## Cuts

Three cuts of the same film, each at two lengths. The content and the beats are identical; a
cut only changes how the captions are set, where the window stands, and how long each beat is
held (`src/look.ts`, `src/pace.ts`).

| Composition | File | What differs |
| --- | --- | --- |
| `DowelLaunch` | `out/dowel-launch.mp4` | The original. Bold Figtree captions under the terminal; the window never moves. 30s. |
| `DowelLaunchTypewriter` | `out/dowel-launch-typewriter.mp4` | Captions in IBM Plex Mono, typed on at 60 characters a second behind a block cursor, with quiet keys under them. The end-card headline is typed too. Nothing else changes. |
| `DowelLaunchTypewriterMoving` | `out/dowel-launch-typewriter-moving.mp4` | The typewriter captions, and the window docks to one side for the three beats that need few columns: right for the failed merge, left for the repair, right again for the clean merge. The caption stands in the space beside it as a left-aligned block. |
| `DowelLaunchLong`, `DowelLaunchTypewriterLong`, `DowelLaunchTypewriterMovingLong` | the same names with `-long` | The same three cuts at 38.5s, for reading time. |

```bash
npm run render:typewriter            # or render:typewriter-moving, render:long, render:typewriter-long ...
COMP=DowelLaunchTypewriter NAME=dowel-launch-typewriter npm run render:chunks
FRAMES=2310 COMP=DowelLaunchLong NAME=dowel-launch-long npm run render:chunks
bash scripts/stills.sh out/dowel-launch-typewriter.mp4 out/stills-typewriter
PACE=long bash scripts/stills.sh out/dowel-launch-long.mp4 out/stills-long
COMP=DowelLaunchTypewriterMoving npm run qa -- 4.4 19.8   # single frames of one cut
```

`DowelLaunch` passes no look, so adding a cut cannot change it: its frames were compared
byte for byte before and after the others were added.

In the moving cut the window keeps its top, height and type size. Docked, it is 34 columns
wide for the merges (the command breaks before `&&`, the error wraps to three rows) and 30 for
the repair. It opens to full width for the two-pane beats, the setup and the catch, which need
all 55 columns.

The long cuts add no content and re-time nothing against anything else. Every cue stays on
the 30-second film clock; `src/pace.ts` runs that clock slower through ten stretches, one per
beat, each starting once the caption is up and the last line has landed. The shortest beats
get the most: the setup goes from 2.0s to 3.5s and "tries to finish" from 1.5s to 2.3s. The
camera's drift runs on real time, so a held beat is never a frozen frame, and sound cues play
where their moment is shown.

## Where the terminal text comes from

`scripts/capture-demo.mjs` builds a throwaway repo in `/tmp/dowel-demo-run` (one type,
`Order`, in `src/types/order.ts`) and runs it twice with its own `HOME`:

1. **Without dowel.** Two plain branches. `agent/data` renames `amount` to `amountCents`;
   `agent/api` adds `src/api/refund.ts`, which returns `order.amount`. `npx tsc --noEmit`
   passes on each branch. Then `git merge agent/data agent/api && npx tsc --noEmit`.
2. **With dowel.** `dowel init`, one config line (`swarm.seam_check_command`), two
   `dowel swarm spawn`, the same two edits, and `dowel hook stop` in each worktree with the
   payload Claude Code sends. The api agent's Stop is blocked; it fixes its file; the real
   merge and typecheck run.

Every command, its stdout, stderr and exit code go into `src/data/captured-demo.json`.
`src/data/demo.ts` picks lines out of that file and fails the render if one is missing.
In the film:

- **Verbatim from the capture:** every command (the two `dowel swarm spawn` commands are
  shown on two lines with the `\` continuation, exactly as they were run), every diff line,
  both tsc errors, and the three parts of the `[dowel]` Stop-hook block that the hero beat
  shows: its first sentence, the compiler error, and the peer snippet (the
  `... (owned by the data agent) currently reads:` line and the one numbered line that holds
  the new field). The rest of the block's opening paragraph is elided and an ellipsis marks
  the cut; the snippet's other three lines are left out. Lines are wrapped to the pane width,
  never reworded.
- **Annotations, drawn as pills:** exit codes (`exit 2`, `exit 2 · blocked`,
  `0 errors · exit 0`). tsc prints nothing on success, so the pill reports the captured exit
  code.
- **Highlights, drawn in amber:** `amount` in both diffs, `--owns <dir>` in the two spawn
  commands, and the snippet line that holds the field data added.
- **Staged, because no Claude session was recorded:** the labels on an agent's steps
  (`tsc passed · Done`, `Stop hook`, `Stop hook exit 0 · Done`, `Update(...)`) and the pane
  titles. `tsc passed` reports a captured exit code: `npx tsc --noEmit` exited 0 on each
  branch, and the render fails if it did not. They are in `STAGED` in `src/data/demo.ts`.

The two merges print the error in slightly different forms, and both are shown as printed:
tsc writes `refund.ts(4,16)` and dowel's Stop-hook block writes `refund.ts(4)` (dowel drops
the column). Both are wrapped at the same word so they read as the same error.

If dowel's output changes, re-run the capture and render again.

The stat card reads `../.context/evals/devsim-scorecard.json` in `calculateMetadata`
(`src/data/scorecard.ts`). From the latest five-trial Opus run it counts, per arm, the trials
whose Stage 2 merge typechecked (`2/5` and `5/5`) and the hidden E2E tests passing at that
merge, summed over the trials (`0/25` and `25/25`). The scorecard records the model only as
`opus`; the version in the card's label is in `COPY.statRun`.

## Beats

| Beat | Time | Caption | What happens |
| --- | --- | --- | --- |
| 1 Cause | 0 to 2.5s | Each agent's typecheck passes. Both say done. | The two panes with their diffs and `tsc passed · Done`. `amount` is boxed in amber in both and a bracket joins them. |
| 2 Effect | 2.5 to 5s | Merged together, it breaks. Now it's your bug. | Smash cut to the merge without dowel, its `TS2339` and `exit 2`. |
| 3 Setup | 5 to 7s | Same task, with dowel. Each agent owns a folder. | Both `dowel swarm spawn` commands, typed, with `--owns <dir>` in amber. |
| 4 Tries to finish | 7 to 8.5s | The api agent tries to finish… | `data` is done and dimmed. `api` reaches its Stop hook and runs `dowel hook stop`. |
| 5 Hero catch | 8.5 to 16.5s | Before it can say done, dowel test-merges both agents. / Blocked before done, with the other agent's new type attached. | The api pane zooms to the whole window: `exit 2 · blocked`, dowel's first sentence, the compiler error. At 11.9s the peer snippet arrives with `amountCents` in amber and holds for 4.6s. |
| 6 Fix | 16.5 to 20.5s | The api agent fixes its own file. Zero babysitting. | The pane clears to the repair diff, left-aligned like everything else. |
| 7 Clean merge | 20.5 to 23.5s | Same merge. Now it compiles. | The same layout and the same command as beat 2, then `0 errors · exit 0`. |
| 8 Stat | 23.5 to 26.5s | | `Parallel merges that compiled`: `without dowel 2/5` → `with dowel 5/5`, and the hidden E2E line under it. |
| 9 End card | 26.5 to 30s | | Mark, wordmark, headline, feature line, install command, footer. |

All timing lives in `src/timeline.ts`. Picture and sound read the same clock.

## How it is built

- **Terminal.** `beats/Tmux.tsx` is one tmux window that never moves or resizes: 1760x778 at
  (80, 64), which is 72% of the frame height. Every pane has a title bar, so the first row of
  text is in the same place in every beat. `terminal/text.ts` wraps each captured line to an
  exact column grid (it only turns a space into a line break) and `terminal/Lines.tsx` draws
  the rows, types commands and scrolls when a pane is full. Terminal type is 52px JetBrains
  Mono on a 72px line (55 columns across the window, 26 in a split pane, 9 rows), and pane
  titles are 34px Figtree, so it stays readable at phone width. For the catch the api pane
  zooms to the whole window, as `prefix + z` does in tmux.
- **Caption.** `components/Captions.tsx` sets the caption directly under the terminal, 32px
  below it, where a film subtitle goes: bold 72px Figtree, one sentence to a line, two lines
  at most, each under 42 characters. The first line never moves. It is in screen space,
  above the camera, so it stays sharp.
- **Camera.** `components/Camera.tsx` centres a world point and zooms around it. In the
  terminal beats it zooms about the middle of the window's bottom edge, by 3% at most, so
  the gap to the caption stays constant. It pushes briefly when something lands, creeps
  otherwise, and never resets at a cut. A few pixels of noise drift keep it alive.
- **Motion blur.** `<CameraMotionBlur shutterAngle={120} samples={6}>` wraps the content.
  Typed text reads a clock held to whole frames (`useStepTime`) so it does not ghost.
- **Two passes.** Soft shadows are drawn in their own unblurred pass under the blurred
  content. See `components/Card.tsx`.
- **Type.** Figtree for every caption, headline, label and number: a plain geometric sans
  with open shapes that stays readable at phone-feed size when set bold. JetBrains Mono
  inside the terminal and the install pill. Instrument Serif only for the `dowel` wordmark.
  The typewriter cuts set captions in IBM Plex Mono SemiBold, whose shapes come from IBM's
  typewriters (`components/Typed.tsx`).
- **Paper.** `#F5F4ED` with 3% grain from `@remotion/noise`, drawn once as a tile.
- **Sound.** `scripts/make-sfx.mjs` synthesizes every cue. Nothing depends on hearing it.

Fonts in `public/fonts` are under the SIL Open Font License (`OFL.txt` covers JetBrains Mono,
`Figtree-OFL.txt` covers Figtree, `IBMPlexMono-OFL.txt` covers IBM Plex Mono; Instrument Serif
is also OFL).

## Social cards

Five 1600x900 cards, rendered at 2x into `out/social` with a 360px-wide copy of each for the
phone-feed check. `npm run social -- --publish` also copies them to `../docs/assets`. They
read in this order:

| File | What it says | Where it comes from |
| --- | --- | --- |
| `dowel-problem.png` | Parallel agents each pass their own checks. Merged, the code breaks. | The names are from `captured-demo.json`, the run the film uses. |
| `dowel-how-it-works.png` | dowel test-merges the work before any agent can say done, in three steps. | The behaviour of `dowel hook stop` (`src/core/seam.ts` in the repo). |
| `dowel-benchmark-results.png` | What was run (the same sprint 5 times each way), what was checked, and the three results as paired bars. | `devsim-scorecard.json`, the five-trial Opus run. |
| `dowel-guardrails-overview.png` | Agents can't say done until it's true: the test-count guard blocking a skipped test. | `src/data/captured-guard.json`, a real run of the guard. |
| `dowel-benchmark-journey.png` | Every feature had to beat plain agents, or get deleted: four features, each kept or killed by a number. | `scorecard.json` (iterations 2 and 6) and `devsim-scorecard.json`. |

- **Source.** `src/social/` has its own entry point (`index.tsx`), so the film's bundle does
  not carry the cards. They share the film's fonts, palette and dowel mark.
- **Numbers.** `src/data/benchmarks.ts` reads both scorecards in `../.context/evals` and fails
  the render if a field is missing. Nothing is typed in by hand, including the counts in the
  benchmark card's "what we ran" lines.
- **Other tools.** The problem card names Orca and T3 Code as tools that run agents side by
  side. The benchmark did not run either of them; it ran plain agents, each in its own copy of
  the repo, which is the setup those tools give you. Check the sentence against their current
  docs before posting.
- **Terminal text.** `node video/scripts/capture-guard.mjs` builds a throwaway repo with 42
  tests in `/tmp/dowel-guard-run`, turns one into `it.skip`, runs `dowel hook stop` and
  records what was printed. The card shows the added diff line, the command, and the first
  sentence of each line dowel printed; an ellipsis marks what was cut. JetBrains Mono draws
  `->` and `=>` as arrows, as it does in a terminal with ligatures on.
- **Rules.** `src/social/rules.tsx` holds the subtraction rules as assertions. All text goes
  through `<T>`, which refuses to render under 40px (42px in the terminal), an em or en dash,
  a chain of middle dots, a word set in capitals, or the benchmark's internal arm names.
- **Colour.** Gray is `without dowel`, green is `with dowel`, and terracotta marks one thing
  per card. The gray and green were checked for colour-blind separation on the cream paper.
