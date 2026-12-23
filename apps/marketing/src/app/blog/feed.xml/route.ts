import { posts } from '@/lib/content';
import { absolute, site } from '@/lib/site';

export const dynamic = 'force-static';

function escape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** RSS 2.0 for the blog, written to `out/blog/feed.xml` at build time. */
export function GET() {
  const items = posts()
    .map(
      (entry) => `    <item>
      <title>${escape(entry.meta.title)}</title>
      <link>${absolute(`/blog/${entry.slug}/`)}</link>
      <guid isPermaLink="true">${absolute(`/blog/${entry.slug}/`)}</guid>
      <pubDate>${new Date(entry.meta.date).toUTCString()}</pubDate>
      <description>${escape(entry.meta.description)}</description>
    </item>`,
    )
    .join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escape(`${site.name} blog`)}</title>
    <link>${absolute('/blog/')}</link>
    <atom:link href="${absolute('/blog/feed.xml')}" rel="self" type="application/rss+xml" />
    <description>${escape(site.tagline)}</description>
    <language>en-in</language>
${items}
  </channel>
</rss>
`;
  return new Response(xml, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
}
