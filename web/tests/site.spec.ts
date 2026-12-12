import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { build, pages, posts } from './helpers';

const INSTALL = 'npm install -g https://github.com/RajanChavada/dowel/releases/download/v0.2.0/rajanc-dowel-0.2.0.tgz';
const TABS = [['Overview', ''], ['Use Cases', 'use-cases/'], ['Quickstart', 'quickstart/'], ['Benchmarks', 'benchmarks/'], ['Blog', 'blog/']];
const MISSING = 'no/such/page/';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const tab = (page: Page, label: string) => nav(page).getByRole('link', { name: label, exact: true });

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

// Walks down the page a frame at a time, so scroll- and view-triggered code runs as it would for a reader.
const scrollThrough = (page: Page) =>
  page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 400) {
      scrollTo(0, y);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });

// Waits for playing animations (the hero terminal fading in) to end. Scroll-linked ones are paused
// and scrubbed by scroll position, so they never finish on their own.
const settle = (page: Page) =>
  page.evaluate(() =>
    Promise.all(document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.finished.catch(() => {}))),
  );

const installHydrated = (page: Page) => expect(page.locator('#install astro-island')).not.toHaveAttribute('ssr');

test('every top tab opens its page and shows as active', async ({ page, baseURL }) => {
  await page.goto('./');
  for (const [label, url] of TABS) {
    await tab(page, label).click();
    await expect(page).toHaveURL(baseURL + url);
    const active = nav(page).locator('[aria-current]');
    await expect(active).toHaveCount(1);
    await expect(active).toHaveText(label);
    await expect(active).toHaveAttribute('aria-current', 'page');
  }
});

test('pages under a tab keep that tab active', async ({ page }) => {
  for (const [url, label] of [['guardrails/', 'Use Cases'], [`blog/${posts()[0].slug}/`, 'Blog']]) {
    await page.goto(url);
    await expect(nav(page).locator('[aria-current]')).toHaveText(label);
  }
});

test('the copy buttons copy exactly the install command', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('./');
  await installHydrated(page);
  for (const button of [page.locator('#install [data-copy]').first(), page.locator('footer [data-copy]')]) {
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await button.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(INSTALL);
    await expect(page.locator('#copy-status')).toHaveText('Copied to clipboard');
  }
});

test('a failed clipboard write shows and announces the failure, never Copied', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) } }),
  );
  await page.goto('./');
  const button = page.locator('footer [data-copy]');
  await button.click();
  await expect(page.locator('#copy-status')).toHaveText(/^Copy failed\. The text is selected/);
  await expect(button.locator('.failed')).toHaveCSS('opacity', '1');
  await expect(button.locator('.copied')).toHaveCSS('opacity', '0');
  await expect(button.locator('.idle')).toHaveCSS('opacity', '0');
});

test('every code block a reader would run or paste has a Copy button', async ({ page }) => {
  for (const url of pages()) {
    await page.goto(url);
    // Output is shown in a <figure> on the pages, and as a `text` block in blog posts. Everything else is copyable.
    const missing = await page.locator('pre').evaluateAll((pres) =>
      pres
        .filter((pre) => !pre.closest('figure') && !pre.querySelector('code.language-text'))
        .filter((pre) => !pre.closest('[data-copy-root]')?.querySelector('[data-copy]'))
        .map((pre) => pre.textContent!.slice(0, 60)),
    );
    expect(missing, `/${url}`).toEqual([]);
  }
});

test('a blog post copies its install command without the trailing newline', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('blog/dowel-with-claude-code-codex-cursor/');
  await page.locator('.prose [data-copy]').first().click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(INSTALL);
  await expect(page.locator('#copy-status')).toHaveText('Copied to clipboard');
});

test('the install tabs work from the keyboard', async ({ page }) => {
  await page.goto('./');
  await installHydrated(page);
  const tabs = page.getByRole('tablist', { name: 'Ways to install dowel' }).getByRole('tab');
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel').filter({ hasText: 'Install the dowel CLI' })).toBeVisible();
});

test('the terminal switches examples from the keyboard and replays the selected command', async ({ page }) => {
  await page.goto('./');
  const example = page.locator('[data-demo] .transcript:visible');
  await expect(example).toContainText('error TS2339');
  await page.getByRole('radio', { name: 'Merge check' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(example).toContainText('Skipped test count increased');
  await expect(example).toContainText('exit 1');
  await page.keyboard.press('ArrowRight');
  await expect(example).toContainText('dowel audit');
  await expect(example).toContainText('1 broken path, 1 missing script');
  await settle(page);
  await page.getByRole('button', { name: 'Replay example' }).click();
  expect(await example.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBeGreaterThan(0);
  await expect(page.getByRole('radio', { name: 'Audit' })).toBeChecked();
  await example.getByRole('link').click();
  await expect(page).toHaveURL(/benchmarks\/#audit$/);
});

test('copying the Codex setup keeps both commands on separate lines', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('./');
  await page.getByRole('button', { name: 'Copy Codex CLI setup' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('dowel init\ncodex mcp add dowel -- dowel mcp --repo .');
});

test('the guide follows the current section when jumping or scrolling back', async ({ page }) => {
  await page.goto('quickstart/#baseline');
  const toc = page.getByRole('navigation', { name: 'On this page' });
  const active = toc.locator('[aria-current="location"]');
  await expect(active).toHaveAttribute('href', '#baseline');
  await toc.locator('[href="#block"]').click();
  await expect(active).toHaveAttribute('href', '#block');
  await page.evaluate(() => scrollTo(0, 0));
  await expect(active).toHaveAttribute('href', '#install');
});

test('the GitHub link goes to the repo', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('[data-github]')).toHaveAttribute('href', 'https://github.com/RajanChavada/dowel');
});

test('the blog index links every post', async ({ page, baseURL }) => {
  for (const post of posts()) {
    await page.goto('blog/');
    await page.locator('[data-post-list]').getByRole('link', { name: post.title }).click();
    await expect(page).toHaveURL(`${baseURL}blog/${post.slug}/`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(post.title);
  }
});

test('the RSS feed parses and lists every post', async ({ page, request }) => {
  const xml = await (await request.get('rss.xml')).text();
  await page.goto('./');
  const items = await page.evaluate((source) => {
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('rss.xml does not parse');
    return [...doc.querySelectorAll('item')].map((item) => ({
      title: item.querySelector('title')!.textContent,
      link: item.querySelector('link')!.textContent,
    }));
  }, xml);
  expect(items).toHaveLength(posts().length);
  for (const post of posts()) {
    expect(items).toContainEqual({ title: post.title, link: `${build().root}/blog/${post.slug}/` });
  }
});

test('old .html pages forward to the new pages and keep the anchor', async ({ page, baseURL }) => {
  const moves = [
    ['quickstart.html#block-output', 'quickstart/#block'],
    ['agents.html', 'use-cases/#agents'],
    ['agents.html#cursor', 'use-cases/#cursor'],
    ['guardrails.html#test-guard', 'guardrails/#test-guard'],
    ['benchmarks.html#removed', 'benchmarks/#killed'],
  ];
  for (const [from, to] of moves) {
    await page.goto(from);
    await expect(page).toHaveURL(baseURL + to);
  }
});

test('every anchor on the old pages still lands on a matching id', async ({ page, baseURL }) => {
  // The ids of the old site's pages, from git history (site/*.html before it was removed).
  const old = {
    quickstart: ['main', 'install', 'baseline', 'baseline-output', 'block', 'block-output', 'your-repo'],
    agents: ['main', 'claude-code', 'codex-cli', 'cursor', 'nous-hermes', 'http', 'matrix', 'mcp-tools'],
    guardrails: ['main', 'seam-check', 'test-guard', 'denials', 'configuration', 'privacy'],
    benchmarks: ['main', 'devsim', 'opus', 'sonnet', 'replays', 'removed', 'reproduce'],
  };
  for (const [name, ids] of Object.entries(old)) {
    for (const id of ids) {
      await page.goto(`${name}.html#${id}`);
      await expect(page).not.toHaveURL(/\.html/);
      const hash = new URL(page.url()).hash.slice(1);
      expect(await page.locator(`[id="${hash}"]`).count(), `${name}.html#${id} went to ${page.url().slice(baseURL!.length)}`).toBe(1);
    }
  }
});

test('a missing path shows the 404 page with the site styles', async ({ page }) => {
  const response = await page.goto(MISSING);
  expect(response!.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(10, 10, 11)');
});

test.describe('with reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('the home page shows everything and nothing animates', async ({ page }) => {
    await page.goto('./');
    await expect(page.getByRole('button', { name: 'Replay example' })).toBeHidden();
    await page.getByRole('radio', { name: 'Test guard' }).check();
    await expect(page.locator('[data-demo] .transcript:visible')).toContainText('Skipped test count increased');
    await scrollThrough(page);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await expect(page.locator('[data-seam-root]')).not.toHaveAttribute('data-mode', 'scroll');
    for (const figure of await page.locator('[data-fig]').all()) await expect(figure).toBeVisible();
    const faded = await page.evaluate(() =>
      [...document.querySelectorAll('main *:not(.copy-btn > :is(.copied, .failed))')]
        .filter((el) => getComputedStyle(el).opacity !== '1' || !['none', ''].includes(getComputedStyle(el).transform))
        .map((el) => el.outerHTML.slice(0, 100)),
    );
    expect(faded).toEqual([]);
  });
});

test('switching to reduced motion mid-page stops every running animation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./');
  const running = () =>
    page.evaluate(() =>
      document.getAnimations().filter((a) => a.playState === 'running').map((a) => ({
        on: (a.effect as KeyframeEffect).target!.outerHTML.slice(0, 50),
        duration: Number(a.effect!.getTiming().duration),
      })),
    );
  await page.locator('[data-bars]').scrollIntoViewIfNeeded();
  await expect.poll(() => page.locator('[data-bar]').first().evaluate((bar) => bar.getAnimations().length)).toBeGreaterThan(0);
  for (const { on, duration } of await running()) expect(duration, `animation length on ${on}`).toBeLessThanOrEqual(300);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // The bars run for over 700ms in all, so anything still going after 150ms was left running.
  await expect.poll(running, { timeout: 150, intervals: [10] }).toEqual([]);
  await expect(page.locator('[data-seam-root]')).not.toHaveAttribute('data-mode', 'scroll');
  for (const figure of await page.locator('[data-fig]').all()) await expect(figure).toBeVisible();
});

test('switching to reduced motion while the hero terminal prints stops it', async ({ page }) => {
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  const lines = page.locator('[data-hero-term] [data-line]');
  const running = () => lines.evaluateAll((els) => els.flatMap((el) => el.getAnimations()).filter((a) => a.playState === 'running').length);
  expect(await running()).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(running, { timeout: 150, intervals: [10] }).toBe(0);
  for (const line of await lines.all()) await expect(line).toHaveCSS('opacity', '1');
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the home page still shows the install command, seam steps and results', async ({ page }) => {
    await page.goto('./');
    await expect(page.getByRole('button', { name: 'Replay example' })).toBeHidden();
    await expect(page.locator('[data-copy]:visible, [role="tablist"]:visible')).toHaveCount(0);
    await page.getByRole('radio', { name: 'Audit' }).check();
    await expect(page.locator('[data-demo] .transcript:visible')).toContainText('1 broken path, 1 missing script');
    await expect(page.locator('#install pre').first()).toContainText(INSTALL);
    for (const figure of await page.locator('[data-fig]').all()) await expect(figure).toBeVisible();
    await expect(page.locator('[data-bars]')).toBeVisible();
  });
});

test('the hero terminal marks only the TS2339 line, with a flat amber band', async ({ page }) => {
  await page.goto('./');
  await settle(page);
  const lines = await page.locator('[data-hero-term] [data-line]').evaluateAll((els) =>
    els.map((el) => {
      const style = getComputedStyle(el);
      return { text: el.textContent!, bg: style.backgroundColor, shadow: style.boxShadow, animations: el.getAnimations().length };
    }),
  );
  const banded = lines.filter((line) => !['rgba(0, 0, 0, 0)', 'transparent'].includes(line.bg));
  expect(banded.map((line) => line.text)).toEqual([expect.stringContaining('error TS2339')]);
  const [r, g, b, a] = banded[0].bg.match(/[\d.]+/g)!.map(Number);
  expect(r > g && g > b && a < 0.25, `amber tint, got ${banded[0].bg}`).toBe(true);
  expect(banded[0]).toMatchObject({ shadow: 'none', animations: 0 });
});

test('both benchmark bars use the same scale at desktop, tablet and phone widths', async ({ page }) => {
  await page.goto('./');
  const results = page.getByRole('region', { name: 'Opus DevSim results' });
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const tracks = await results.locator('tbody tr:first-child [data-bar]').evaluateAll((bars) =>
      bars.map((bar) => bar.parentElement!.clientWidth),
    );
    expect(tracks[0], `at ${width}px`).toBeGreaterThan(0);
    expect(tracks[1], `at ${width}px`).toBe(tracks[0]);
    expect(await results.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
});

test.describe('the desktop seam walkthrough', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  // Scrolls step n (0-based) to the middle of the screen and waits for its figure to finish fading in.
  const showStep = async (page: Page, n: number) => {
    const step = page.locator('[data-step]').nth(n);
    await step.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expect(step).toHaveAttribute('data-active', '');
    await settle(page);
  };

  test('is scroll-linked when motion is allowed', async ({ page }) => {
    await page.goto('./');
    await expect(page.locator('[data-seam-root]')).toHaveAttribute('data-mode', 'scroll');
    const remaining = () => page.locator('#seam-check .merge').evaluate((el) =>
      parseFloat(getComputedStyle(el).getPropertyValue('--remaining')),
    );
    await expect.poll(remaining).toBeGreaterThan(0);
    await page.getByRole('link', { name: 'How it works' }).click();
    await expect.poll(remaining).toBe(0);
    for (const i of [1, 2, 3, 0]) {
      await showStep(page, i);
      await expect(page.locator('[data-stage] [data-fig]').nth(i)).not.toHaveAttribute('inert');
      await expect(page.locator('[data-stage] [data-fig][inert]')).toHaveCount(3);
    }
    await page.evaluate(() => scrollTo(0, 0));
    await expect.poll(remaining).toBeGreaterThan(0);
  });

  test('keyboard focus never lands on a hidden figure', async ({ page }) => {
    await page.goto('./');
    await showStep(page, 0);
    await page.locator('[data-stage] pre').first().focus();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      await settle(page);
      const hidden = await page.evaluate(() => {
        for (let el = document.activeElement; el; el = el.parentElement) {
          if (getComputedStyle(el).opacity === '0') return el.outerHTML.slice(0, 80);
        }
        return null;
      });
      expect(hidden, `after Tab ${i + 1}`).toBeNull();
    }
  });

  test('the merge error in step 2 fits its pane and takes the pointer', async ({ page }) => {
    await page.goto('./');
    await showStep(page, 1);
    const fig = page.locator('[data-stage] [data-fig]').nth(1);
    const pre = fig.locator('pre');
    expect(await pre.evaluate((el) => el.scrollWidth - el.clientWidth), 'hidden sideways scroll').toBeLessThanOrEqual(0);
    const line = (await fig.locator('.block', { hasText: 'TS2339' }).boundingBox())!;
    const label = await fig.getAttribute('aria-label');
    for (const x of [0.1, 0.5, 0.9]) {
      const owner = await page.evaluate(
        ([px, py]) => document.elementFromPoint(px, py)?.closest('[data-fig]')?.getAttribute('aria-label'),
        [line.x + line.width * x, line.y + 8],
      );
      expect(owner, `pointer at ${x * 100}% of the error line`).toBe(label);
    }
  });
});

test.describe('on a 390x844 phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('the tabs fit on screen and are big enough to tap', async ({ page, baseURL }) => {
    await page.goto('./');
    for (const [label] of TABS) {
      const box = (await tab(page, label).boundingBox())!;
      expect(box.x, label).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, label).toBeLessThanOrEqual(390);
      expect(box.height, label).toBeGreaterThanOrEqual(44);
    }
    await tab(page, 'Blog').tap();
    await expect(page).toHaveURL(baseURL + 'blog/');
  });

  test('deep links and on-page links land below the sticky header', async ({ page }) => {
    const below = async (id: string, from: string) => {
      const header = (await page.locator('body > header').boundingBox())!;
      const target = (await page.locator(`[id="${id}"]`).boundingBox())!;
      expect(target.y, `${from}: #${id} is under the header`).toBeGreaterThanOrEqual(header.y + header.height);
    };
    const links = ['#seam-check', 'quickstart/#baseline', 'use-cases/#test-guard', 'use-cases/#support', 'guardrails/#test-guard',
      'benchmarks/#opus', 'benchmarks/#replays', 'blog/dowel-with-claude-code-codex-cursor/#codex-cli'];
    for (const link of links) {
      await page.goto(link);
      await below(link.split('#')[1], link);
    }
    await page.goto('quickstart/');
    await page.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: '2. Save a baseline' }).tap();
    await expect(page).toHaveURL(/#baseline$/);
    await below('baseline', 'quickstart table of contents');
  });

  test('the footer install command wraps instead of hiding behind a scroll', async ({ page }) => {
    await page.goto('./');
    const pre = page.locator('footer pre');
    await expect(pre).toContainText(INSTALL);
    expect(await pre.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('the TS2339 error is within one short scroll of the top', async ({ page }) => {
    await page.goto('./');
    const line = page.locator('[data-hero-term] [data-line]', { hasText: 'error TS2339' });
    expect((await line.boundingBox())!.y).toBeLessThan(1000);
  });
});

for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 780 }, { width: 320, height: 700 }]) {
  test.describe(`at ${viewport.width}px wide`, () => {
    test.use({ viewport, hasTouch: true });

    for (const url of [...pages(), MISSING]) {
      test(`/${url} does not scroll sideways, and its tables fit`, async ({ page }) => {
        await page.goto(url);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        const clipped = await page.locator('[role="region"]:visible').evaluateAll((regions) =>
          regions.filter((r) => r.scrollWidth > r.clientWidth).map((r) => r.getAttribute('aria-label')),
        );
        expect(clipped).toEqual([]);
      });
    }
  });
}

for (const url of [...pages(), MISSING]) {
  test(`/${url} logs no console errors`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(url);
    await scrollThrough(page);
    await page.waitForLoadState('networkidle');
    // The browser reports the 404 status of the missing page itself; nothing else may fail.
    expect(errors.filter((e) => !(url === MISSING && /status of 404/.test(e)))).toEqual([]);
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 700 }]) {
  test.describe(`at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    for (const url of [...pages(), MISSING]) {
      test(`/${url} has no serious or critical axe issues`, async ({ page }) => {
        await page.goto(url);
        await settle(page);
        const { violations } = await new AxeBuilder({ page }).analyze();
        const bad = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
      });
    }
  });
}

test('the home page stays within its layout shift and JavaScript budgets', async ({ page }) => {
  const { base, dir } = build();
  const assets: string[] = [];
  // Our own files only; the GoatCounter script (about 3.3 KB gzipped) is served by GoatCounter.
  page.on('response', (r) => {
    const url = new URL(r.url());
    if (['script', 'stylesheet'].includes(r.request().resourceType()) && url.origin === new URL(page.url()).origin) assets.push(url.pathname);
  });
  await page.goto('./');
  await scrollThrough(page);
  await page.waitForLoadState('networkidle');
  const shift = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let total = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
            if (!entry.hadRecentInput) total += entry.value;
          }
        }).observe({ type: 'layout-shift', buffered: true });
        setTimeout(() => resolve(total), 300);
      }),
  );
  const inline = await page.evaluate(() =>
    [...document.querySelectorAll('script:not([src]):not([type="application/ld+json"])')].map((s) => s.textContent ?? '').join(''),
  );
  const gz = (ext: string) => assets.filter((a) => a.endsWith(ext)).reduce((n, a) => n + gzipSync(fs.readFileSync(path.join(dir, a.slice(base.length)))).length, 0);
  const js = gz('.js') + gzipSync(inline).length;
  const css = gz('.css');
  console.log(`home: JS ${(js / 1000).toFixed(1)} KB gzipped, CSS ${(css / 1000).toFixed(1)} KB gzipped, layout shift ${shift.toFixed(3)}`);
  expect(shift).toBeLessThanOrEqual(0.1);
  expect(js).toBeLessThanOrEqual(45_000);
});
