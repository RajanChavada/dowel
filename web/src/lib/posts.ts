import { getCollection } from 'astro:content';

export const posts = async () => (await getCollection('blog')).sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
export const formatDate = (d: Date) => d.toISOString().slice(0, 10);
