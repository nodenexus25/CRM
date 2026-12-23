import type { Metadata, Viewport } from 'next';

import '@talentflow/ui/tokens.css';
import './globals.css';

import { Analytics, ConsentBanner } from '@/components/consent';
import { JsonLd } from '@/components/json-ld';
import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';
import { absolute, OG_IMAGE, site } from '@/lib/site';

export const metadata: Metadata = {
  metadataBase: new URL(site.url),
  title: { default: `${site.name}: ${site.tagline}`, template: `%s · ${site.name}` },
  description: site.description,
  applicationName: site.name,
  keywords: ['ATS', 'applicant tracking system', 'recruitment CRM', 'staffing agency software', 'recruiting software India', 'GST invoicing'],
  alternates: { canonical: '/', types: { 'application/rss+xml': absolute('/blog/feed.xml') } },
  openGraph: {
    type: 'website',
    siteName: site.name,
    title: `${site.name}: ${site.tagline}`,
    description: site.description,
    url: site.url,
    locale: 'en_IN',
    images: [OG_IMAGE],
  },
  twitter: { card: 'summary_large_image', title: `${site.name}: ${site.tagline}`, description: site.description, images: [OG_IMAGE.url] },
  robots: { index: true, follow: true },
  icons: { icon: '/icon.svg' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#ffffff',
};

const organization = {
  '@context': 'https://schema.org',
  '@type': 'Organization',
  name: site.name,
  url: site.url,
  logo: absolute('/icon.svg'),
  email: site.salesEmail,
  contactPoint: [
    { '@type': 'ContactPoint', contactType: 'sales', email: site.salesEmail },
    { '@type': 'ContactPoint', contactType: 'customer support', email: site.supportEmail },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-IN">
      <body className="flex min-h-dvh flex-col">
        <JsonLd data={organization} />
        <SiteHeader />
        <main id="main" className="flex-1">
          {children}
        </main>
        <SiteFooter />
        <ConsentBanner />
        <Analytics />
      </body>
    </html>
  );
}
