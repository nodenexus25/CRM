import type { MetadataRoute } from 'next';

import { HELP_ARTICLES } from '@talentflow/help';

import { COMPETITORS } from '@/lib/competitors';
import { changelog, legalDocs, posts } from '@/lib/content';
import { absolute } from '@/lib/site';

export const dynamic = 'force-static';

/**
 * Only indexable pages: draft legal templates and unverified comparisons carry
 * `noindex` and are left out here too.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const latestChange = changelog()[0]?.meta.date;
  const page = (path: string, priority: number, lastModified?: string): MetadataRoute.Sitemap[number] => ({
    url: absolute(path),
    priority,
    ...(lastModified ? { lastModified } : {}),
  });
  return [
    page('/', 1),
    page('/pricing/', 0.9),
    page('/features/', 0.8),
    page('/demo/', 0.8),
    page('/security/', 0.6),
    page('/switch/', 0.7),
    ...COMPETITORS.map((entry) => page(`/switch/${entry.slug}/`, 0.6)),
    page('/compare/', 0.5),
    ...COMPETITORS.filter((entry) => entry.compare && entry.reviewed).map((entry) => page(`/compare/${entry.slug}/`, 0.6, entry.checked)),
    page('/contact/', 0.5),
    page('/help/', 0.6),
    ...HELP_ARTICLES.map((article) => page(`/help/${article.slug}/`, 0.4)),
    page('/blog/', 0.6, posts()[0]?.meta.date),
    ...posts().map((entry) => page(`/blog/${entry.slug}/`, 0.5, entry.meta.date)),
    page('/changelog/', 0.4, latestChange),
    page('/legal/', 0.2),
    ...legalDocs()
      .filter((doc) => doc.meta.status === 'reviewed')
      .map((doc) => page(`/legal/${doc.slug}/`, 0.2, doc.meta.updated)),
  ];
}
