# Growth visuals verification

The four cards and the Baton test-count guard clip are in [docs/assets/growth-2026-12](../docs/assets/growth-2026-12/). The poster comes from the final MP4 at 12 seconds.

## Reproduce

Run from the repository root with Node 24 and FFmpeg. Remotion uses the bundled fonts. Set `BROWSER` to a local Chromium executable if needed.

```sh
npm install && npm run build
npm --prefix video ci
node video/scripts/capture-denial.mjs
npm --prefix video run typecheck
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON video/scripts/verify-numbers.mjs
node video/scripts/prototype-guardrail.mjs
node video/scripts/render-growth-cards.mjs
```

```sh
cd video
REMOTION_FONTS=local npx --no-install remotion render src/guardrail-index.tsx \
  dowel-guardrail-clip ../docs/assets/growth-2026-12/dowel-guardrail-clip.mp4 \
  --codec=h264 --pixel-format=yuv420p --muted --concurrency=4 \
  ${BROWSER:+--browser-executable="$BROWSER"}
cd ..
clip=docs/assets/growth-2026-12/dowel-guardrail-clip.mp4
mkdir -p video/out/qa/growth
for seconds in 2 6.5 12; do
  beat="video/out/qa/growth/clip-beat-$seconds"
  ffmpeg -v error -y -ss "$seconds" -i "$clip" -frames:v 1 "$beat.png"
  ffmpeg -v error -y -i "$beat.png" -vf scale=360:-1:flags=lanczos -frames:v 1 "$beat-360.png"
done
cp video/out/qa/growth/clip-beat-12.png docs/assets/growth-2026-12/dowel-guardrail-clip-poster.png
cp video/out/qa/growth/clip-beat-12-360.png video/out/qa/growth/dowel-guardrail-clip-poster-360.png
ffprobe -v error -show_entries stream=codec_type,codec_name,width,height,r_frame_rate,pix_fmt,nb_frames:format=duration \
  -of default=noprint_wrappers=1 "$clip"
```

## Clip layout and visual checks

I rendered both layouts at frames 120, 390 and 720, at 1920px and at 360px wide. Both used the same cuts at 4.5 and 8.5 seconds.

| Layout | What I saw at 360px |
| --- | --- |
| A. Full-width terminal, caption below | The diff fit on one row, and the two count changes fit on one row each. The caption stayed in the same place in all three beats. |
| B. Docked terminal, caption beside it | The narrower terminal wrapped the baseline and the diff to two lines each. Each count change wrapped, so the last beat needed four output lines. |

I chose layout A. The clip holds the blocked result for 6.5 seconds. I checked stills from the final MP4 at 2, 6.5 and 12 seconds at both widths.

I inspected all four final cards and the poster at full size and at 360px. I checked that the text fit its panels, the commands and metric values were readable, and that the diagram arrows ended at the process boundary. The 360px card and poster copies and the three encoded clip stills are in `video/out/qa/growth/`. The 12 prototype images are in `video/out/qa/clip-prototype/`.

## Command output

The root build and the video type check each exited 0.

```text
> dowel-launch-video@0.0.0 typecheck
> tsc --noEmit
```

```text
dowel-c4-architecture: rules passed, rendered at 3200×1800 and 360px wide.
dowel-seam-sequence: rules passed, rendered at 3200×1800 and 360px wide.
dowel-small-multiples-benchmarks: rules passed, rendered at 3200×1800 and 360px wide.
dowel-denial-memory: rules passed, rendered at 3200×1800 and 360px wide.
```

```text
Captured post-tool denial (exit 2), repeat (attempt 2), and Bash block (exit 2).
```

```text
codec_name=h264
codec_type=video
width=1920
height=1080
pix_fmt=yuv420p
r_frame_rate=60/1
nb_frames=900
duration=15.000000
```

FFmpeg decoded all 900 frames without errors.

The focused hook, seam and test guard suite also passed.

```text
 Test Files  3 passed (3)
      Tests  26 passed (26)
```

## Number sources

The [benchmark report](../docs/BENCHMARKS.md) is the published wording. The prose memory replay count comes from that report. The raw hard-set scorecard lists 12 ky PRs and reports the cost delta on 11 pairs. The card calls 18 the report count. The [companion scorecard](../.context/evals/growth-visuals-scorecard.json) also records the Haiku name and picks out the Opus Hono trial from the committed per-run results.

The denial card uses exact excerpts to fit the available columns and meet the card typography rules. The capture preserves complete stdout and stderr, including the original separator and timestamp.

```text
Metric | Displayed values | Source
Opus merge tsc | 2/5 → 5/5 | .context/evals/devsim-scorecard.json + report §1
Opus merge E2E | 0/25 → 25/25 | .context/evals/devsim-scorecard.json + report §1
Opus full sprint | 1/5 → 5/5 | .context/evals/devsim-scorecard.json + report §1
Sonnet merge tsc | 2/5 → 5/5 | .context/evals/devsim-scorecard.json + report §1
Sonnet final E2E | 5/25 → 5/25 | .context/evals/devsim-scorecard.json + report §1
Opus 5.5 sample / cost | 5 pairs, +$0.10/sprint | .context/evals/devsim-scorecard.json + report §1; model label from .context/evals/scorecard.json
Sonnet sample / wait barrier | 5 pairs, 30.0s → 321.4s | .context/evals/devsim-scorecard.json stage1WallSeconds means + report §1
ky sample / typecheck | Haiku 5.5, 15/arm, 15/15 → 10/15 → 15/15 | .context/evals/scorecard.json iteration 6 + report §2
ky hidden tests | 44.6% → 76.2% → 76.3% (+31.7 pts) | .context/evals/scorecard.json iteration 6 Notes + Seam minus without dowel + report §2
Hono #5512 Sonnet | 3 pairs, 18.7% → 52.0%, +33.3 pts (+8, +32, +60 pts) | .context/evals/scorecard.json sonnetHono paired runs + report §2
Hono #5512 Opus | 1 pair, 0/1 → 1/1 | .context/evals/growth-visuals-scorecard.json + original trials + report §2
Prose memory | +15.8% cost, 0% lift, 18 ky PRs | .context/evals/scorecard.json iteration 2 for cost/lift; report §3 for coverage
Architecture | 7 MCP tools, FTS5 | src/runtime/mcp-server.ts + README.md
Seam | blocked Stop exit 2, restored Stop and merge exit 0, $0 on clean pass | captured-demo.json + src/core/seam.ts + README.md
Denial card | exit 2 × 3, repeat attempt 2, shell attempt 3 | captured-denial.json
Baton clip | exit 2, passing 42 → 41, skipped 0 → 1 | captured-guard.json
All displayed figures reconciled.
```

The first dependency install hit device minimum-age rules for two transitive packages. The video package pins `node-releases` to 2.0.65 and `electron-to-chromium` to 1.5.493. The install succeeded. npm reported six high-severity audit findings in the imported video tooling. Dependency upgrades were outside this asset change. The pre-existing root lockfile edit is preserved in the ignored file `video/out/qa/root-install-lock.patch`.

## Files in the commit

```text
.context/evals/growth-visuals-scorecard.json
docs/assets/growth-2026-12/dowel-c4-architecture.png
docs/assets/growth-2026-12/dowel-denial-memory.png
docs/assets/growth-2026-12/dowel-guardrail-clip-poster.png
docs/assets/growth-2026-12/dowel-guardrail-clip.mp4
docs/assets/growth-2026-12/dowel-seam-sequence.png
docs/assets/growth-2026-12/dowel-small-multiples-benchmarks.png
video/.gitignore
video/GROWTH-VISUALS.md
video/README.md
video/package-lock.json
video/package.json
video/public/fonts/Figtree-500.woff2
video/public/fonts/Figtree-600.woff2
video/public/fonts/Figtree-700.woff2
video/public/fonts/Figtree-OFL.txt
video/public/fonts/IBMPlexMono-600.woff2
video/public/fonts/IBMPlexMono-OFL.txt
video/public/fonts/InstrumentSerif-Regular.woff2
video/public/fonts/JetBrainsMono-Bold.woff2
video/public/fonts/JetBrainsMono-Medium.woff2
video/public/fonts/JetBrainsMono-Regular.woff2
video/public/fonts/OFL.txt
video/public/sfx/chime.wav
video/public/sfx/key-1.wav
video/public/sfx/key-2.wav
video/public/sfx/key-3.wav
video/public/sfx/snap.wav
video/public/sfx/swish.wav
video/public/sfx/thud.wav
video/public/sfx/tick.wav
video/remotion.config.ts
video/scripts/capture-demo.mjs
video/scripts/capture-denial.mjs
video/scripts/capture-guard.mjs
video/scripts/make-sfx.mjs
video/scripts/prototype-guardrail.mjs
video/scripts/qa-stills.mjs
video/scripts/render-chunks.sh
video/scripts/render-growth-cards.mjs
video/scripts/social.sh
video/scripts/stills.sh
video/scripts/verify-numbers.mjs
video/src/DowelLaunch.tsx
video/src/GuardrailClip.tsx
video/src/Root.tsx
video/src/SoundDesign.tsx
video/src/beats/Cards.tsx
video/src/beats/Tmux.tsx
video/src/captions.ts
video/src/components/Camera.tsx
video/src/components/Captions.tsx
video/src/components/Card.tsx
video/src/components/DowelPin.tsx
video/src/components/Grain.tsx
video/src/components/Icons.tsx
video/src/components/Masked.tsx
video/src/components/Typed.tsx
video/src/data/benchmarks.ts
video/src/data/captured-demo.json
video/src/data/captured-denial.json
video/src/data/captured-guard.json
video/src/data/demo.ts
video/src/data/denial.ts
video/src/data/growth-benchmarks.ts
video/src/data/guard-clip.ts
video/src/data/guard.ts
video/src/data/scorecard.ts
video/src/fonts.ts
video/src/guardrail-index.tsx
video/src/index.ts
video/src/look.ts
video/src/motion.ts
video/src/pace.ts
video/src/social/Frame.tsx
video/src/social/GrowthArchitecture.tsx
video/src/social/GrowthBenchmarks.tsx
video/src/social/GrowthDenial.tsx
video/src/social/GrowthFrame.tsx
video/src/social/GrowthSeam.tsx
video/src/social/Guardrail.tsx
video/src/social/HowItWorks.tsx
video/src/social/Journey.tsx
video/src/social/Problem.tsx
video/src/social/Proof.tsx
video/src/social/growth-index.tsx
video/src/social/index.tsx
video/src/social/rules.tsx
video/src/terminal/Lines.tsx
video/src/terminal/text.ts
video/src/theme.ts
video/src/timeline.ts
video/tsconfig.json
```
