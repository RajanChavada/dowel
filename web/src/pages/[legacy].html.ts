// The old site's pages (quickstart.html, ...) forward to their new addresses. The script keeps the
// #anchor, renaming the ones that changed; the meta refresh covers browsers without JavaScript.
import type { APIRoute } from 'astro';
import { CANONICAL_ROOT, href } from '../lib/site';

const moved: Record<string, [string, Record<string, string>]> = {
  quickstart: ['/quickstart/', { 'baseline-output': 'baseline', 'block-output': 'block' }],
  agents: ['/use-cases/', { '': 'agents', matrix: 'support' }],
  guardrails: ['/guardrails/', {}],
  benchmarks: ['/benchmarks/', { removed: 'killed' }],
};

export const getStaticPaths = () => Object.keys(moved).map((legacy) => ({ params: { legacy } }));

export const GET: APIRoute = ({ params }) => {
  const [path, anchors] = moved[params.legacy!];
  const to = href(path);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Moved | dowel</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="${CANONICAL_ROOT}${path}">
<meta http-equiv="refresh" content="0; url=${to}">
<script>var a=${JSON.stringify(anchors)},h=location.hash.slice(1);h=a[h]||h;location.replace(${JSON.stringify(to)}+(h?"#"+h:""));</script>
</head>
<body><p>This page moved to <a href="${to}">${CANONICAL_ROOT}${path}</a>.</p></body>
</html>
`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
};
