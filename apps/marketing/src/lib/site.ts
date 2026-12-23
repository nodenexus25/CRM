/**
 * Public URLs and switches for the marketing site. Every value is inlined at
 * build time (NEXT_PUBLIC_*), so one build per environment.
 */
function trim(url: string): string {
  return url.replace(/\/+$/, '');
}

export const site = {
  name: 'TalentFlow',
  /** Where this site is served (canonical URLs, sitemap, OG). */
  url: trim(process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3001'),
  /** The product: sign-in, signup. */
  appUrl: trim(process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'),
  /** The API origin + prefix: pricing and the demo form. */
  apiUrl: `${trim(process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000')}/${process.env.NEXT_PUBLIC_API_PREFIX ?? 'api/v1'}`,
  turnstileSiteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '',
  /** Cookieless analytics (Plausible or a compatible host), loaded only after consent. */
  analyticsDomain: process.env.NEXT_PUBLIC_PLAUSIBLE_DOMAIN ?? '',
  analyticsScript: process.env.NEXT_PUBLIC_PLAUSIBLE_SCRIPT ?? 'https://plausible.io/js/script.js',
  salesEmail: process.env.NEXT_PUBLIC_SALES_EMAIL ?? 'sales@talentflow.app',
  supportEmail: process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? 'support@talentflow.app',
  tagline: 'The ATS and recruitment CRM for staffing agencies',
  description:
    'TalentFlow runs a recruitment agency end to end: jobs, candidates, pipelines, client submissions, placements, invoices and reports in one workspace. Priced in INR and USD, with GST invoices.',
};

export const NAV = [
  { href: '/features/', label: 'Features' },
  { href: '/pricing/', label: 'Pricing' },
  { href: '/switch/', label: 'Switch to TalentFlow' },
  { href: '/blog/', label: 'Blog' },
] as const;

/** Default social card (`src/app/og.png/route.tsx`). Pages that set their own `openGraph` repeat it. */
export const OG_IMAGE = { url: '/og.png', width: 1200, height: 630, alt: `${site.name}: ${site.tagline}` };

export function absolute(path: string): string {
  return `${site.url}${path.startsWith('/') ? path : `/${path}`}`;
}
