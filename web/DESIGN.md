# dowel website

Visitors should be able to copy the install command, see what dowel prints and understand why a merge failed without leaving the first page.

## Page layout

- Content width 1216px with gutters from 16px to 48px. Thin rules with a plus at either end separate the home page sections.
- The header stays at the top. Below 768px it puts the five navigation links on their own 44px row. Leave space for the header when linking to a section.
- At 960px and wider, the introduction and terminal share a row in a 45 to 55 ratio. On smaller screens, the install command comes first. Keep the first merge error within a short scroll.
- The terminal shows three recorded examples. Native radio buttons select an example with a tap, click or arrow key. All three share the same space so the controls stay put.
- The merge walkthrough shows both branches, the combined code, the message to the API agent and the fix. At desktop widths the example stays beside the active step. On smaller screens each step includes its own example.
- Follow with commands for one agent or several agents, setup instructions, benchmark results and posts. Keep the install command in the footer too.
- The setup table becomes one block per tool when it has less than 52rem of space. Keep a copy button beside each tool's commands.
- Guides and articles share a section list. At 1024px and wider the list stays visible and marks the section being read. Keep paragraphs to about 66 characters per line.

## Type and color

Astro serves the three variable fonts locally. Use Space Grotesk for headings, IBM Plex Sans for prose and controls, and JetBrains Mono for commands, output and dates. Keep code ligatures off and table figures aligned.

| Role | Size |
| --- | --- |
| Captions and compact code | 13px |
| Controls and terminal | 14px |
| Body | 17px |
| Lead and third-level headings | 21px |
| Wordmark | 26px |
| Section headings | 28px to 40px, up to 44px on the home page |
| Page titles | 38px to 64px |
| Home page title | 40px to 76px |

| Token | Color | Use |
| --- | --- | --- |
| ink-950 | #0a0a0b | Page and text on amber |
| ink-900 | #111113 | Terminal and code |
| ink-850 | #19191c | Terminal and table headers |
| ink-800 | #303034 | Rules and borders |
| ink-700 | #414146 | Outlines |
| ink-400 | #a4a4ad | Secondary text |
| ink-300 | #bebec5 | Supporting text |
| ink-100 | #f6f6f5 | Primary text |
| amber | #ffb000 | Logo, pixel lettering, primary action, keyboard focus, active controls, errors and chart bars |

Use flat surfaces with 1px borders. Corner radii are 6px on controls, 8px on code and 12px on the main terminal. The TS2339 line gets a flat 10% amber background. Keyboard focus uses a 2px amber outline.

## Motion

Use the browser's normal scrolling. Keep every command selectable and leave the page readable when JavaScript is off. Nothing loops indefinitely.

| Element | Trigger | Duration |
| --- | --- | --- |
| Pixel wordmark | Load, example change or replay | 290ms, with four 260ms cursor blinks |
| Commands and output | Same as the wordmark | 250ms per command, 150ms per line |
| Branch diagram | Scroll into view | Follows the scroll position |
| Merge walkthrough | Scroll in either direction | Rail follows the scroll position, examples fade over 150ms and print over 200ms per line |
| Command output | First time in view | 180ms per line with a stagger capped at 300ms |
| Benchmark bars | First time the table comes into view | 300ms per bar, 60ms apart |
| Install and use case tabs | Selection | 150ms panel fade |
| Copy feedback | Press | 150ms fade, result stays for 1.6s |
| Guide navigation | Section change | 160ms |

Respect reduced motion on load and when the setting changes. Display the final output immediately, hide Replay, show the four merge examples inline and keep the comparison bars at their measured lengths. Keep labels and numbers visible throughout.

## Verify changes

1. Build the CLI with `npm run build` at the repository root.
2. In `web/`, run `npm run real-output` after changing CLI examples. The script runs the examples in temporary directories and saves the output in `src/data/real-output.json`. Use those results for terminal excerpts.
3. Read benchmark numbers from the published report. Keep the report line on each result so the tests can compare it to `docs/BENCHMARKS.md`. Use equal bar scales for both groups.
4. Run `node scripts/og.mjs` after changing the logo, article titles or quoted output in the share images.
5. Run `npm test` in `web/`. This builds the site for both `/dowel/` and `/` and checks the pages in Chromium. The home page budget is 45,000 bytes of compressed first-party JavaScript and at most 0.1 cumulative layout shift.
6. Inspect the home page and guides on desktop and at 320px, 360px and 390px. Check the keyboard controls, copied commands, section links, scroll direction changes and reduced motion.
