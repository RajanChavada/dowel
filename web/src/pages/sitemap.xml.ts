// The old site published /dowel/sitemap.xml. Keep that address working by pointing it at the
// sitemap @astrojs/sitemap writes.
import { CANONICAL_ROOT } from '../lib/site';

export const GET = () =>
  new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>${CANONICAL_ROOT}/sitemap-0.xml</loc></sitemap>
</sitemapindex>
`,
    { headers: { 'Content-Type': 'application/xml' } },
  );
