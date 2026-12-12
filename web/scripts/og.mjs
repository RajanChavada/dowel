// Renders the 1200x630 share images into public/og/. Run `node scripts/og.mjs` after changing a post
// title or the real output they quote.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('../', import.meta.url));
const out = JSON.parse(fs.readFileSync(web + 'src/data/real-output.json', 'utf8'));
const font = (pkg, file) => fs.readFileSync(`${web}node_modules/@fontsource-variable/${pkg}/files/${file}`).toString('base64');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const stderr = out.seam.stderr.trimEnd().split('\n').slice(2);
const terminal = (lines) =>
  `<pre class="term">${lines.map((l) => `<span${/TS\d{4}|^exit 2/.test(l) ? ' class="hot"' : ''}>${esc(l)}</span>`).join('\n')}</pre>`;
const table = (caption, rows) =>
  `<table><caption>${esc(caption)}</caption>${rows.map(([a, b, hot]) => `<tr><td>${esc(a)}</td><td class="${hot ? 'hot' : ''}">${esc(b)}</td></tr>`).join('')}</table>`;

const cards = {
  default: ['Stop parallel coding agents from breaking the merge.', terminal([...stderr, 'exit 2'])],
  'seam-check-parallel-agents': ['Two agents pass their own typecheck. The merge still breaks.', terminal([...stderr, 'exit 2'])],
  'why-we-deleted-always-on-prose-memory': [
    'Why we deleted always-on prose memory',
    table('Always-on prose memory, 18 real pull requests', [['Token cost', '+15.8%', true], ['Hidden-test lift', '0%', true], ['Review comments prevented', '0/9', true]]),
  ],
  'dowel-with-claude-code-codex-cursor': [
    'How to use dowel with Claude Code, Codex, and Cursor',
    table('Blocks the agent from finishing', [['Claude Code', 'Yes, through hooks', true], ['Codex CLI', 'Hooks tested with sample events'], ['Cursor', 'Run dowel check yourself'], ['Nous Hermes', 'MCP tools only']]),
  ],
};

const css = `
@font-face { font-family: Display; src: url(data:font/woff2;base64,${font('space-grotesk', 'space-grotesk-latin-wght-normal.woff2')}); font-weight: 300 700; }
@font-face { font-family: Mono; src: url(data:font/woff2;base64,${font('jetbrains-mono', 'jetbrains-mono-latin-wght-normal.woff2')}); font-weight: 100 800; }
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: 630px; background: #0a0a0b; color: #ededf0; padding: 56px 64px; display: grid; grid-template-rows: auto auto 1fr; gap: 28px; font-family: Display, sans-serif; }
.brand { display: flex; align-items: center; gap: 12px; font-size: 28px; font-weight: 600; letter-spacing: -0.01em; }
h1 { font-size: 54px; line-height: 1.06; font-weight: 600; letter-spacing: -0.025em; max-width: 1000px; }
.proof { align-self: end; border: 1px solid #26262b; border-radius: 8px; background: #121214; padding: 22px 26px; overflow: hidden; }
.term { font: 19px/1.5 Mono, monospace; color: #94949c; white-space: pre-wrap; font-variant-ligatures: none; }
.hot { color: #ffb000; }
table { width: 100%; border-collapse: collapse; font: 24px/1.3 Display, sans-serif; font-variant-numeric: tabular-nums; }
caption { text-align: left; font: 18px Mono, monospace; color: #94949c; padding-bottom: 10px; }
td { padding: 9px 0; border-top: 1px solid #26262b; }
td + td { text-align: right; }
`;
const mark = `<svg width="30" height="30" viewBox="0 0 20 20"><rect x="1.5" y="4.5" width="8" height="11" rx="1" fill="none" stroke="#ededf0" stroke-width="1.2"/><rect x="10.5" y="4.5" width="8" height="11" rx="1" fill="none" stroke="#ededf0" stroke-width="1.2"/><rect x="5" y="8.5" width="10" height="3" rx="1.5" fill="#ffb000"/></svg>`;

fs.mkdirSync(web + 'public/og', { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (const [name, [title, proof]] of Object.entries(cards)) {
  await page.setContent(`<!doctype html><style>${css}</style><div class="brand">${mark}dowel</div><h1>${esc(title)}</h1><div class="proof">${proof}</div>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${web}public/og/${name}.png` });
}
await browser.close();
