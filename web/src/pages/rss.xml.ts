import rss from '@astrojs/rss';
import { posts } from '../lib/posts';
import { CANONICAL_ROOT } from '../lib/site';

export async function GET() {
  return rss({
    title: 'dowel blog',
    description: 'Notes from building dowel: what breaks when coding agents work in parallel, what we measured, and what we removed.',
    site: CANONICAL_ROOT + '/',
    items: (await posts()).map((post) => ({
      title: post.data.title,
      description: post.data.description,
      pubDate: post.data.date,
      link: `${CANONICAL_ROOT}/blog/${post.id}/`,
    })),
  });
}
