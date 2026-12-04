# dowel site: design (candidate A, terminal-native)

The site should feel like a good terminal: dark, quiet, and exact. dowel is a CLI, so the
page leads with what the CLI prints. Everything else stays out of the way.

## Direction

- Dark first, and dark only. The page is near-black. Code and terminal output sit on a
  slightly raised surface with a 1px hairline. No light mode, because one well-tuned
  theme beats two average ones.
- One accent: amber `#ffb000`, the colour of an old phosphor terminal. It marks a signal
  and nothing else: the active tab, an exit code `2`, an error code, a link you should
  follow, a benchmark bar for the dowel arm. Never decoration, never a gradient, never
  a background wash. One exception: a flat 10% amber band behind the hero terminal's
  `TS2339` line, so the eye lands on the error first.
- Real output only. Every terminal block on the site is text the CLI really printed.
  `scripts/real-output.mjs` runs the repo's own build and saves the output to
  `src/data/real-output.json`. The pages read from that file, and a test fails if the
  CLI's output drifts from the site. On phones the hero terminal leaves out the api
  agent's own passing check, so the error starts within one short scroll.
- Flat. No shadows, no glow, no blur, no cards inside cards. Surfaces are separated by
  1px hairlines and by space.

References: ghostty.org (the terminal is the product shot), zed.dev (calm dark UI,
generous type), bun.sh (install box first).

## Type

| Role | Family | Why |
| --- | --- | --- |
| Headings, wordmark | Space Grotesk (variable, 500 and 600) | Geometric with odd, personal details (the `a`, `G`, `t`). Reads as engineered, not corporate. |
| Body and UI | IBM Plex Sans (variable, 400 and 500) | Built for technical reading. Tabular figures available. Pairs with mono without a jump. |
| Code and terminal | JetBrains Mono (variable, 400 and 600) | Tall x-height, clear `0/O` and `1/l/I`. Ligatures off, so `->` stays two characters. |

All three are self-hosted from Fontsource packages through Astro's Fonts API (latin subset
only, about 108 KB in total). Astro computes metric-matched fallbacks, so text does not
jump when the web font arrives.

Type scale. Six sizes, plus the wordmark:

| Token | Size / line height | Used for |
| --- | --- | --- |
| `text-meta` | 13px / 1.5 | Captions, table notes, dates, small labels |
| `text-ui` | 14px / 1.55 | Nav, tabs, buttons, all code and terminal text |
| `text-body` | 17px / 1.65 | Paragraphs, lists, table cells |
| `text-lead` | 21px / 1.45 | Hero subhead, h3, page intros |
| `text-h2` | 24px to 32px / 1.15 | Section headings |
| `text-h1` | 38px to 56px / 1.04 | One per page |
| Wordmark | 19px | The `dowel` wordmark in the top bar, nothing else |

- Headings: Space Grotesk 600, tracking `-0.02em` at h1, `-0.01em` at h2. Sentence case.
  No italics, no split colours, no gradient text.
- Body prose is capped at 66ch.
- Numbers in tables and stats use `tabular-nums`.

## Palette

Five neutrals and one accent. Nothing else appears in component code.

| Token | Hex | Use |
| --- | --- | --- |
| `ink-950` | `#0a0a0b` | Page background |
| `ink-900` | `#121214` | Raised surface: terminal, code, install box, tables |
| `ink-800` | `#26262b` | Every hairline and border |
| `ink-400` | `#94949c` | Secondary text (6.6:1 on the page) |
| `ink-100` | `#ededf0` | Primary text (17:1 on the page) |
| `amber` | `#ffb000` | The one accent. Text on amber is `ink-950`. |

Radius: `4px` on controls (buttons, tabs, inputs), `6px` on surfaces. Nothing rounder.

Focus: a 2px amber outline with a 2px offset, on every interactive element.

## Spacing and layout

- One spacing scale in 4px steps: 4, 8, 12, 16, 24, 32, 48, 64, 96, 128. Tailwind's
  default `--spacing: 0.25rem` produces exactly these values; off-scale values like
  `p-[13px]` are not used.
- Content width 1152px with 24px gutters (16px under 640px).
- Sections are separated by 96px (64px on mobile) and a full-width hairline. No section
  labels above headings.
- Top bar: 56px, flat `ink-950`, 1px bottom hairline, sticky. On mobile it becomes two
  rows: wordmark and GitHub on top, a 44px tab row underneath that scrolls sideways.

## Motion

Motion is used where it explains something or confirms an action. Everything else is still.
All Motion code runs inside `scopeMotion(setup, { matchMedia: ... })`, so it never runs
when the visitor asks for reduced motion and it cleans up if that setting changes.
`animate()` from `motion/mini` is not tied to the scope, so each cleanup also cancels the
animations still running on its own elements (`cancelAnimations` in `src/lib/motion.ts`). CSS
transitions sit inside `@media (prefers-reduced-motion: no-preference)`. Only `transform`
and `opacity` animate. No `transition-all`.

| What moves | When | How long | Reduced motion |
| --- | --- | --- | --- |
| Hero terminal lines | Once, on load | 180ms per line, 35ms stagger, starts at 120ms | Shown at once |
| Seam check stage (desktop, 1024px and up) | Scroll-linked with Motion `scroll()`: the progress rail scales with scroll, and the active step's figure crossfades in | Rail follows the scroll. Crossfade 220ms, opacity plus 6px rise, ease-out `[0.22, 1, 0.36, 1]` | Four stacked steps, each with its own figure. No sticky, no scroll link. Same on mobile. |
| Tab underline (install, use cases) | When a tab is selected | 160ms `scaleX` from the left, ease-out | Instant |
| Tab panel | When a tab is selected | 150ms opacity | Instant |
| Copy button | On click | Label swaps with 150ms opacity and scale 0.96 to 1. Press is `scale(0.97)` for 100ms. "Copied", or "Failed" when the clipboard refuses (the text is then selected), stays 1.6s. | Instant swap. Screen readers hear the same outcome from a live region either way. |
| Benchmark bars (Overview) | Once, when they enter the viewport (`inView`) | 300ms `scaleX` from 0, 60ms stagger | Full width at once |

What stays still: the top bar, page loads, headings, paragraphs, tables, the blog list,
the footer, hover states (colour only, and only on devices that hover). Nothing loops.
Nothing fades up on scroll. No scroll hijacking: the seam check uses normal page scroll.
Inactive seam steps dim to 0.85 opacity, not lower, so their text keeps 4.5:1 contrast.
The four seam figures share one stage cell on desktop. The hidden ones are `inert`, kept in
sync with the active step, so they never take keyboard focus or the pointer.

## Components

Base UI (`@base-ui/react`) provides the two tab sets (install box, use cases). They are
restyled from scratch with the tokens above: no library radius, shadow or colour survives.
Base UI is written for React, and it runs here on Preact's compatibility layer
(`@astrojs/preact` with `compat: true`). With React the home page shipped 93 KB of
gzipped JavaScript, over the 90 KB budget; with Preact it ships about 40 KB, and the
components behave the same (the tests check keyboard use).
Panels are kept mounted, so all tab content is in the static HTML for search engines and
for readers without JavaScript. The copy button is a plain `<button>` handled by one small
script for the whole site, with an `aria-live` region for the announcement. Every code block
a reader would run or paste has one, blog posts included: a small Sätteri plugin
(`src/lib/blog-markup.mjs`) adds it to Markdown code blocks at build time, except `text`
blocks, which hold CLI output.

The mobile tab row is a horizontally scrolling `<nav>`, not a menu, so every tab is one tap
away and there is no menu state to manage.

## Section blueprint (Overview)

1. Hero, two columns at 5:7.
   - Left: h1 "Stop parallel coding agents from breaking the merge.", a one-sentence
     subhead, the install box (npm, Agent prompt, Source), then one line of plain
     metadata.
   - Right: a terminal showing the api agent's own typecheck passing, then the real
     `Stop` hook output with `TS2339` and exit code `2`.
2. How the seam check works. Four steps: each agent passes alone, dowel merges in a
   scratch copy, only the owner gets the error with the other agent's type, the fix
   compiles. Desktop: a sticky stage on the right, driven by scroll. Mobile and reduced
   motion: four stacked steps.
3. Use cases. Tabs: One agent (test guard, denial memory, `dowel check`) and Parallel
   agents (worktrees, `dowel note`, seam check). Each shows the failure, the command, and
   real output.
4. Works with your stack. A plain table: Claude Code gets hooks; Codex, Cursor and Hermes
   get MCP tools; Orca, Conductor and plain worktrees work through `dowel swarm join`.
   On phones it becomes one block per tool, because four columns do not fit in 390px.
   Every page must fit 390px, 360px and 320px without sideways scrolling, tables included
   (tested). Below 384px the four-column tables use 8px cell padding. Wider tables become
   one block per row, each value under its column name: the benchmark replays below
   1024px, and blog tables with four or more columns below 640px.
5. Benchmarks. The Opus table with bars, the Sonnet ceiling and the deleted prose memory
   beside it, links to the full page and the raw JSON. The Benchmarks page renders the
   report's full tables straight from `docs/BENCHMARKS.md` at build time
   (`src/data/report.ts`), and a test fails if a row drops a figure.
6. From the blog. Date, title, one line.
7. Footer. Install command, privacy line, links.

## Slop check (what this design refuses)

- No cream and terracotta, no purple or indigo, no gradients, no glow.
- No italic or two-colour headline. No dot or pill above a heading. No all-caps kickers.
- No icon card grids, no emoji, no nested cards, no coloured left borders.
- No fade-up on every section, no hover lift, no `transition-all`.
- No invented numbers. Every figure comes from `docs/BENCHMARKS.md` and a test checks it.
- No macOS traffic-light dots on the terminal. It is a frame with a title, not a costume.
