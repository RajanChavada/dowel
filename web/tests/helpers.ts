import { test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

export const web = path.resolve(import.meta.dirname, '..');
export const repo = path.resolve(web, '..');
const SITE = 'https://rajanchavada.github.io';

const listFiles = (dir: string) => {
  if (!fs.existsSync(dir)) throw new Error(`${dir} is missing. Run npm run build:all first.`);
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)));
};

// The build the current project serves: dist at /dowel/, or dist-root at /. Its absolute URLs
// (canonical, sitemap, RSS) start with root.
export function build() {
  const base = new URL(test.info().project.use.baseURL!).pathname;
  const dir = path.join(web, base === '/' ? 'dist-root' : 'dist');
  const root = SITE + base.replace(/\/$/, '');
  return { base, dir, root, files: listFiles(dir), read: (file: string) => fs.readFileSync(path.join(dir, file), 'utf8') };
}

// Every page a visitor can land on, relative to the base: '', 'blog/', 'blog/<slug>/', ...
// Both builds hold the same pages, so this reads dist and works while tests are being collected.
export const pages = () =>
  listFiles(path.join(web, 'dist'))
    .filter((file) => file.endsWith('index.html'))
    .map((file) => file.slice(0, -'index.html'.length))
    .sort();

export const posts = () =>
  fs.readdirSync(path.join(web, 'src/content/blog')).map((file) => {
    const body = fs.readFileSync(path.join(web, 'src/content/blog', file), 'utf8');
    return { slug: file.replace(/\.md$/, ''), title: JSON.parse(body.match(/^title: (".*")$/m)![1]) as string };
  });
