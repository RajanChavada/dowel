// Screenshots pages at 1440x900 and 390x844 (2x on mobile; 1x with FULL=1 to keep full-page files small). Usage: node scripts/shoot.mjs <outDir> <name>=<path> ...
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { start } from './serve.mjs';

const [outDir, ...pages] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const server = await start(0);
const origin = `http://127.0.0.1:${server.address().port}/dowel/`;
const browser = await chromium.launch();
const full = process.env.FULL === '1';
for (const [label, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: label === 'mobile' && !full ? 2 : 1 });
  for (const spec of pages) {
    const [name, path] = spec.split('=');
    await page.goto(origin + path, { waitUntil: 'networkidle' });
    // Scroll down and back first, so view-triggered animations (the benchmark bars) have run.
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 400) {
        scrollTo(0, y);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      scrollTo(0, 0);
    });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${outDir}/${name}-${label}.png`, fullPage: full });
  }
  await page.close();
}
await browser.close();
server.close();
