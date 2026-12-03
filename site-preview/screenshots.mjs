import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { preview } from './verify.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.DOWEL_PLAYWRIGHT_PATH ?? 'playwright');
const output = new URL('./', import.meta.url);
const server = await preview();
const errors = [];
const routes = ['index.html', 'quickstart.html', 'agents.html#cursor', 'guardrails.html', 'benchmarks.html'];
const proof = new Map([['index.html', 'landing'], ['agents.html#cursor', 'cursor'], ['benchmarks.html', 'benchmarks']]);
const browser = await chromium.launch({ executablePath: process.env.DOWEL_CHROME });

function watch(page) {
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
}

try {
  for (const base of ['/', '/dowel/']) {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport });
      watch(page);
      for (const route of routes) {
        const response = await page.goto(server.origin + base + route, { waitUntil: 'networkidle' });
        assert.equal(response.status(), 200, route);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route + ': page overflows');
        await page.getByRole('heading', { level: 1 }).waitFor();
        if (base === '/dowel/' && proof.has(route)) {
          const size = viewport.width === 390 ? 'mobile' : 'desktop';
          const filename = proof.get(route) + '-' + size + '.png';
          await page.screenshot({ path: fileURLToPath(new URL(filename, output)) });
        }
      }
      const sonnet = page.getByRole('button', { name: 'Sonnet', exact: true });
      await sonnet.focus();
      await sonnet.press('Enter');
      assert.equal(await sonnet.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#sonnet').isVisible(), true);
      assert.equal(await page.locator('#opus').isVisible(), false);
      await page.getByRole('button', { name: 'Opus 5.5' }).click();
      assert.equal(await page.locator('#opus').isVisible(), true);
      assert.equal(await page.locator('#sonnet').isVisible(), false);
      await page.close();
    }
  }

  const fallback = await browser.newPage({ javaScriptEnabled: false });
  watch(fallback);
  await fallback.goto(server.origin + '/dowel/benchmarks.html', { waitUntil: 'networkidle' });
  assert.equal(await fallback.locator('#opus').isVisible(), true);
  assert.equal(await fallback.locator('#sonnet').isVisible(), true);
  await fallback.close();

  const player = await browser.newPage();
  watch(player);
  await player.goto(server.origin + '/dowel/');
  await player.locator('video').evaluate(async video => {
    video.muted = true;
    await video.play();
    video.pause();
  });
  await player.close();

  assert.deepEqual(errors, []);
  console.log('Browser check: 20 page loads, 0 horizontal overflows, 0 console errors, 0 page errors, 0 failed HTTP responses');
  console.log('Keyboard model switch, no-JavaScript results, and MP4 playback: PASS');
  console.log('Screenshots: 6 PNGs at 1440x900 and 390x844');
} finally {
  await browser.close();
  server.close();
}
