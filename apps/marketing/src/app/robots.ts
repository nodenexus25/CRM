import type { MetadataRoute } from 'next';

import { absolute, site } from '@/lib/site';

export const dynamic = 'force-static';

/**
 * Production allows crawling; any other build (staging, previews) says
 * "Disallow: /" so a staging copy never competes with the real site.
 */
export default function robots(): MetadataRoute.Robots {
  const production = process.env.MARKETING_INDEXABLE === 'true';
  return production
    ? { rules: [{ userAgent: '*', allow: '/' }], sitemap: absolute('/sitemap.xml'), host: site.url }
    : { rules: [{ userAgent: '*', disallow: '/' }] };
}
