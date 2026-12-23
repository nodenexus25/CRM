import { Database, Fingerprint, KeyRound, Lock, ScrollText, ShieldCheck, Trash2, UserX } from 'lucide-react';
import type { Metadata } from 'next';

import { PageHeader } from '@/components/page-header';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Security and data protection',
  description: 'How TalentFlow protects candidate and client data: workspace isolation, two-factor sign-in, IP allowlists, audit trails, exports and erasure.',
  alternates: { canonical: '/security/' },
};

/** Same statements as the in-app security page; each describes shipped behaviour (docs/SECURITY.md). */
const SECTIONS = [
  {
    icon: Database,
    title: 'Every workspace is isolated',
    body: 'Each workspace’s rows carry its id, and PostgreSQL row-level security refuses any query that is not scoped to it, enforced in the database and not only in application code. Files are stored under per-workspace keys and served through short-lived signed links.',
  },
  {
    icon: Fingerprint,
    title: 'Two-factor sign-in',
    body: 'Members can protect their sign-in with an authenticator app and one-time recovery codes, and admins can require it for everyone. Codes cannot be replayed; 2FA secrets are encrypted at rest with AES-256-GCM and recovery codes are stored only as hashes.',
  },
  {
    icon: Lock,
    title: 'Network and session controls',
    body: 'Admins can restrict a workspace to office or VPN addresses (IPv4 and IPv6), cap how long a session lives, and see and sign out every active session. Sign-in attempts are rate limited and accounts lock after repeated failures.',
  },
  {
    icon: KeyRound,
    title: 'Passwords',
    body: 'Passwords are hashed with Argon2id. New passwords are checked against known breaches through the Have I Been Pwned range API: only the first five characters of a SHA-1 hash ever leave our servers.',
  },
  {
    icon: ScrollText,
    title: 'Audit trail',
    body: 'Sign-ins, record changes, permission changes, exports and support access are written to a per-workspace audit log that admins can read and download. Our staff can act inside a workspace only through impersonation, and every such action is marked in that workspace’s log.',
  },
  {
    icon: ShieldCheck,
    title: 'Encryption',
    body: 'Traffic is encrypted with TLS. Sessions use httpOnly, SameSite cookies with CSRF protection and rotating refresh tokens; a reused refresh token signs out the whole session.',
  },
  {
    icon: UserX,
    title: 'Candidate rights',
    body: 'Export everything held about a candidate for an access request, or erase their personal data on request. Erasure keeps placements and figures as an anonymous record. Inactive candidates can be erased automatically after a retention period you choose.',
  },
  {
    icon: Trash2,
    title: 'Your data, your exit',
    body: 'Download the whole workspace, every record plus résumés and attachments, at any time, even after a subscription has lapsed. Deleting a workspace removes every record and file after a cooling-off period and issues a deletion certificate anyone can verify.',
  },
] as const;

export default function SecurityPage() {
  return (
    <>
      <PageHeader
        eyebrow="Security"
        title="Built to hold other people’s careers"
        intro={`A recruitment CRM holds CVs, salaries and contact details of people who never signed up for it. Here is how ${site.name} looks after them.`}
      />
      <div className="container py-16">
        <div className="grid gap-6 md:grid-cols-2">
          {SECTIONS.map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-xl border border-border bg-card p-6 shadow-card">
              <h2 className="flex items-center gap-2 font-semibold">
                <Icon className="size-4 text-primary" aria-hidden="true" />
                {title}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
            </div>
          ))}
        </div>
        <div className="mx-auto mt-10 max-w-3xl space-y-3 rounded-xl border border-border bg-muted/40 p-6 text-sm text-muted-foreground">
          <p>
            <strong className="text-foreground">Single sign-on.</strong> SAML 2.0 and OpenID Connect are configured with Enterprise customers during
            onboarding.
          </p>
          <p>
            <strong className="text-foreground">Reporting a vulnerability.</strong> Email{' '}
            <a className="font-medium text-primary hover:underline" href="mailto:security@talentflow.app">
              security@talentflow.app
            </a>
            . We acknowledge reports within two working days.
          </p>
        </div>
      </div>
    </>
  );
}
