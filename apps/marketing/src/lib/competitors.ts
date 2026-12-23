import { MIGRATION_PRESETS, type CurrentSystem, type MigrationSource } from '@talentflow/types';

/**
 * Systems agencies move to TalentFlow from. Each has a "switch from" page
 * (how the move works, built on the import preset the app ships) and, for the
 * vendors, a comparison page.
 *
 * Comparison rows about another vendor are written from their public material
 * and go stale. `reviewed` stays false until someone has checked the rows
 * against the vendor's current site; until then the page carries a banner and
 * is kept out of the sitemap and search indexes.
 */
export interface Competitor {
  slug: Exclude<CurrentSystem, 'other' | 'none'>;
  name: string;
  /** Import preset in the app (Settings → Import). */
  preset: MigrationSource;
  /** One line: who usually comes to us from this system. */
  whoMoves: string;
  /** Is there a comparison page (vendors only)? */
  compare: boolean;
  reviewed: boolean;
  /** Last time the rows were checked against the vendor's public material. */
  checked: string;
  /** Comparison rows: their side is deliberately cautious and general. */
  rows: { topic: string; them: string; us: string }[];
}

const SHARED_ROWS = {
  currency: 'Prices in INR and USD; INR invoices carry GST (CGST/SGST or IGST) and your GSTIN',
  seats: 'A base price that includes seats, then a per-seat price; no minimum contract on monthly plans',
  isolation: 'Each workspace is isolated in the database itself (PostgreSQL row-level security), not only in the application',
  trial: '14-day trial on every self-serve plan, no card needed to start',
};

export const COMPETITORS: readonly Competitor[] = [
  {
    slug: 'spreadsheets',
    name: 'spreadsheets',
    preset: 'EXCEL',
    whoMoves: 'Agencies running their desk on Excel or Google Sheets, a shared inbox and WhatsApp.',
    compare: false,
    reviewed: true,
    checked: '2026-12-23',
    rows: [],
  },
  {
    slug: 'zoho-recruit',
    name: 'Zoho Recruit',
    preset: 'ZOHO_RECRUIT',
    whoMoves: 'Agencies that want staffing-specific placements, invoicing and commission tracking without configuring a general suite.',
    compare: true,
    reviewed: false,
    checked: '2026-12-23',
    rows: [
      { topic: 'Built for', them: 'Agencies and corporate HR teams, as part of the wider Zoho suite', us: 'Staffing and recruitment agencies only' },
      { topic: 'Pricing', them: 'Per-user plans; see their pricing page for current INR and USD prices', us: SHARED_ROWS.seats },
      { topic: 'Billing and GST', them: 'Invoicing through other Zoho products', us: SHARED_ROWS.currency },
      { topic: 'Placements to invoice', them: 'Check their current placement and billing features', us: 'Offer → placement → invoice line, with margin and recruiter commission splits' },
      { topic: 'Data isolation', them: 'Multi-tenant SaaS (see their security documentation)', us: SHARED_ROWS.isolation },
      { topic: 'Moving over', them: '—', us: 'An import preset that reads the Zoho Recruit CSV export column names' },
    ],
  },
  {
    slug: 'ceipal',
    name: 'Ceipal',
    preset: 'CEIPAL',
    whoMoves: 'Indian and offshore desks that want simpler pricing and an ATS their recruiters learn in a day.',
    compare: true,
    reviewed: false,
    checked: '2026-12-23',
    rows: [
      { topic: 'Built for', them: 'Staffing firms, with a strong US IT-staffing focus', us: 'Staffing and recruitment agencies, priced for India first' },
      { topic: 'Pricing', them: 'Typically quoted per user; check their site for current plans', us: SHARED_ROWS.seats },
      { topic: 'Billing and GST', them: 'Check their invoicing and tax support for Indian entities', us: SHARED_ROWS.currency },
      { topic: 'Trial', them: 'Usually a sales-led demo', us: SHARED_ROWS.trial },
      { topic: 'Data isolation', them: 'Multi-tenant SaaS (see their security documentation)', us: SHARED_ROWS.isolation },
      { topic: 'Moving over', them: '—', us: 'An import preset that reads the Ceipal Excel export column names' },
    ],
  },
  {
    slug: 'manatal',
    name: 'Manatal',
    preset: 'MANATAL',
    whoMoves: 'Agencies that outgrew a lightweight ATS and need submissions, placements, invoices and reports in one place.',
    compare: true,
    reviewed: false,
    checked: '2026-12-23',
    rows: [
      { topic: 'Built for', them: 'Recruitment agencies and HR teams, with AI candidate recommendations', us: 'Staffing and recruitment agencies, from first call to invoice' },
      { topic: 'Pricing', them: 'Per-user plans in USD; check their pricing page', us: SHARED_ROWS.seats },
      { topic: 'Billing and GST', them: 'Check their invoicing support', us: SHARED_ROWS.currency },
      { topic: 'Reporting', them: 'Built-in reports; check their current report builder', us: 'Report builder, custom dashboards and scheduled email reports on Growth and Pro' },
      { topic: 'Data isolation', them: 'Multi-tenant SaaS (see their security documentation)', us: SHARED_ROWS.isolation },
      { topic: 'Moving over', them: '—', us: 'An import preset that reads the Manatal CSV export column names' },
    ],
  },
  {
    slug: 'jobdiva',
    name: 'JobDiva',
    preset: 'JOBDIVA',
    whoMoves: 'Smaller desks paying for an enterprise system they use a fraction of.',
    compare: true,
    reviewed: false,
    checked: '2026-12-23',
    rows: [
      { topic: 'Built for', them: 'Larger US staffing firms, sold as an enterprise system', us: 'Agencies from 1 to 100 recruiters, self-serve' },
      { topic: 'Pricing', them: 'Quoted by their sales team', us: SHARED_ROWS.seats },
      { topic: 'Getting started', them: 'Implementation project with their team', us: 'Sign up, pick a pipeline template, import, and work the same day' },
      { topic: 'Billing and GST', them: 'US-centric billing', us: SHARED_ROWS.currency },
      { topic: 'Data isolation', them: 'See their security documentation', us: SHARED_ROWS.isolation },
      { topic: 'Moving over', them: '—', us: 'An import preset that reads the JobDiva export column names' },
    ],
  },
  {
    slug: 'bullhorn',
    name: 'Bullhorn',
    preset: 'BULLHORN',
    whoMoves: 'Agencies that want the core of a staffing CRM without the per-seat cost and the add-on marketplace.',
    compare: true,
    reviewed: false,
    checked: '2026-12-23',
    rows: [
      { topic: 'Built for', them: 'Staffing firms of every size, with a large partner marketplace', us: 'Staffing and recruitment agencies that want the essentials built in' },
      { topic: 'Pricing', them: 'Per user, quoted by their sales team, in USD or GBP', us: SHARED_ROWS.seats },
      { topic: 'Billing and GST', them: 'Back-office billing through separate products or partners', us: SHARED_ROWS.currency },
      { topic: 'Trial', them: 'Sales-led demo', us: SHARED_ROWS.trial },
      { topic: 'Data isolation', them: 'See their security documentation', us: SHARED_ROWS.isolation },
      { topic: 'Moving over', them: '—', us: 'An import preset that reads the Bullhorn list export column names' },
    ],
  },
];

export function competitor(slug: string): Competitor | undefined {
  return COMPETITORS.find((entry) => entry.slug === slug);
}

export function exportSteps(entry: Competitor): string[] {
  return MIGRATION_PRESETS[entry.preset].exportSteps;
}

/** Display name in sentences: "Zoho Recruit", but "a spreadsheet". */
export function fromLabel(entry: Competitor): string {
  return entry.slug === 'spreadsheets' ? 'spreadsheets' : entry.name;
}
