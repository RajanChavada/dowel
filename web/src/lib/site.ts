export const REPO = 'https://github.com/RajanChavada/dowel';
export const VERSION = '0.1.2';
export const RELEASE = `${REPO}/releases/tag/v${VERSION}`;
export const INSTALL = `npm install -g ${REPO}/releases/download/v${VERSION}/rajanc-dowel-${VERSION}.tgz`;
export const SOURCE_INSTALL = `git clone ${REPO}.git && cd dowel\nnpm install && npm run build && npm link`;
export const AGENT_PROMPT = `Install the dowel CLI (it needs Node.js 22.5 or newer):
${INSTALL}
Then run \`dowel init\` at the root of this repo and tell me which agents it detected and which files it created.`;
export const PRIVACY = "dowel's CLI has no telemetry. This site counts page views with GoatCounter, which sets no cookies. GitHub Pages, the host, logs visitor IP addresses for security.";
export const SITE_NAME = 'dowel';
export const blob = (file: string) => `${REPO}/blob/main/${file}`;

// '/dowel' in the Pages build, '' in the root build.
const base = import.meta.env.BASE_URL.replace(/\/$/, '');
export const CANONICAL_ROOT = import.meta.env.SITE.replace(/\/$/, '') + base;
export const href = (path: string) => base + path;
export const canonical = (pathname: string) => CANONICAL_ROOT + pathname.slice(base.length);

export const TABS = [
  { id: 'overview', label: 'Overview', path: '/' },
  { id: 'use-cases', label: 'Use Cases', path: '/use-cases/' },
  { id: 'quickstart', label: 'Quickstart', path: '/quickstart/' },
  { id: 'benchmarks', label: 'Benchmarks', path: '/benchmarks/' },
  { id: 'blog', label: 'Blog', path: '/blog/' },
] as const;
export type TabId = (typeof TABS)[number]['id'];
