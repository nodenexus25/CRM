import Link from 'next/link';

import { COMPETITORS } from '@/lib/competitors';
import { site } from '@/lib/site';

import { ConsentSettingsLink } from './consent';
import { Logo } from './logo';

const COLUMNS = [
  {
    title: 'Product',
    links: [
      { label: 'Features', href: '/features/' },
      { label: 'Pricing', href: '/pricing/' },
      { label: 'Security', href: '/security/' },
      { label: 'Changelog', href: '/changelog/' },
      { label: 'Book a demo', href: '/demo/' },
    ],
  },
  {
    title: 'Switch',
    links: [
      ...COMPETITORS.map((competitor) => ({ label: `From ${competitor.name}`, href: `/switch/${competitor.slug}/` })),
      { label: 'Compare', href: '/compare/' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'Blog', href: '/blog/' },
      { label: 'Contact sales', href: '/contact/' },
      { label: 'Help centre', href: '/help/' },
      { label: 'Support', href: `mailto:${site.supportEmail}` },
      { label: 'Legal', href: '/legal/' },
    ],
  },
] as const;

export function SiteFooter() {
  return (
    <footer className="border-t border-border bg-muted/40">
      <div className="container grid gap-10 py-12 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div className="space-y-3">
          <Logo className="text-primary" />
          <p className="max-w-sm text-sm text-muted-foreground">{site.tagline}. Jobs, candidates, submissions, clients, placements and invoices in one workspace.</p>
        </div>
        {COLUMNS.map((column) => (
          <div key={column.title} className="space-y-3">
            <p className="text-sm font-medium">{column.title}</p>
            <ul className="space-y-2">
              {column.links.map((link) => (
                <li key={link.href}>
                  {link.href.startsWith('mailto:') ? (
                    <a href={link.href} className="text-sm text-muted-foreground hover:text-foreground">
                      {link.label}
                    </a>
                  ) : (
                    <Link href={link.href} className="text-sm text-muted-foreground hover:text-foreground">
                      {link.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-border">
        <div className="container flex flex-col items-start justify-between gap-3 py-5 text-xs text-muted-foreground sm:flex-row sm:items-center">
          <p>
            © {new Date().getFullYear()} {site.name}. All rights reserved.
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/legal/privacy/" className="hover:text-foreground">
              Privacy
            </Link>
            <Link href="/legal/terms/" className="hover:text-foreground">
              Terms
            </Link>
            <Link href="/legal/cookies/" className="hover:text-foreground">
              Cookies
            </Link>
            <ConsentSettingsLink />
          </div>
        </div>
      </div>
    </footer>
  );
}
