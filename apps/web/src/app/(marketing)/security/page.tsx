import { Database, Fingerprint, KeyRound, Lock, ScrollText, ShieldCheck, Trash2, UserX } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export const metadata: Metadata = {
  title: 'Security & data protection',
  description:
    'How TalentFlow protects candidate and client data: tenant isolation, two-factor sign-in, IP allowlists, audit trails, exports and erasure.',
};

const SECTIONS = [
  {
    icon: Database,
    title: 'Every workspace is isolated',
    body: 'Each workspace’s rows carry its id, and PostgreSQL row-level security refuses any query that is not scoped to it — enforced in the database, not only in application code. Files are stored under per-workspace keys and served through short-lived signed links.',
  },
  {
    icon: Fingerprint,
    title: 'Two-factor sign-in',
    body: 'Members can protect their sign-in with an authenticator app (TOTP) and one-time recovery codes, and admins can require it for everyone. Codes cannot be replayed; 2FA secrets are encrypted at rest with AES-256-GCM and recovery codes are stored only as hashes.',
  },
  {
    icon: Lock,
    title: 'Network and session controls',
    body: 'Admins can restrict a workspace to office or VPN addresses (IPv4 and IPv6 CIDR blocks), cap how long a session lives, and see and sign out every active session. Sign-in attempts are rate limited and accounts lock after repeated failures.',
  },
  {
    icon: KeyRound,
    title: 'Passwords',
    body: 'Passwords are hashed with Argon2id. New passwords are checked against known breaches through the Have I Been Pwned range API — only the first five characters of a SHA-1 hash ever leave our servers. Workspaces can set a longer minimum length and an expiry.',
  },
  {
    icon: ScrollText,
    title: 'Audit trail',
    body: 'Sign-ins, changes to records, permission changes, exports and support access are written to a per-workspace audit log that admins can read and download as CSV. Platform staff can only act inside a workspace through impersonation, and every such action is marked in that workspace’s audit log.',
  },
  {
    icon: ShieldCheck,
    title: 'Encryption',
    body: 'Traffic is encrypted with TLS. Authentication uses httpOnly, SameSite cookies with CSRF protection and rotating refresh tokens; a reused refresh token signs out the whole session family.',
  },
  {
    icon: UserX,
    title: 'Candidate rights',
    body: 'Export everything held about a candidate for an access request, or erase their personal data on request. Erasure keeps placements and figures intact as an anonymous record and leaves a proof of erasure without the data. Inactive candidates can be erased automatically after a retention period you choose.',
  },
  {
    icon: Trash2,
    title: 'Your data, your exit',
    body: 'Download the whole workspace — every record as CSV and JSON, plus resumes and attachments — at any time, even when a subscription has lapsed. Deleting a workspace removes every record and file after a cooling-off period and issues a deletion certificate anyone can verify. Tax invoices are kept only as long as the law requires.',
  },
] as const;

export default function SecurityPage() {
  return (
    <div className="container py-20">
      <div className="mx-auto max-w-2xl text-center">
        <Badge variant="secondary">Security</Badge>
        <h1 className="mt-4 text-4xl font-semibold tracking-tight">Built to hold other people’s careers</h1>
        <p className="mt-4 text-muted-foreground">
          A recruitment CRM holds CVs, salaries and contact details of people who never signed up for it. Here is how
          TalentFlow looks after them.
        </p>
      </div>

      <div className="mt-14 grid gap-6 md:grid-cols-2">
        {SECTIONS.map(({ icon: Icon, title, body }) => (
          <Card key={title}>
            <CardHeader className="gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Icon className="size-4 text-primary" aria-hidden="true" />
                {title}
              </CardTitle>
              <CardDescription className="leading-relaxed">{body}</CardDescription>
            </CardHeader>
          </Card>
        ))}
      </div>

      <Card className="mx-auto mt-10 max-w-3xl">
        <CardContent className="space-y-2 p-6 text-sm text-muted-foreground">
          <p>
            <strong className="text-foreground">Single sign-on.</strong> SAML 2.0 and OpenID Connect settings can be saved
            today; SSO sign-in is switched on with Enterprise customers during onboarding.
          </p>
          <p>
            <strong className="text-foreground">Reporting a vulnerability.</strong> Email{' '}
            <a className="font-medium text-primary hover:underline" href="mailto:security@talentflow.app">
              security@talentflow.app
            </a>
            . We acknowledge reports within two working days.
          </p>
          <p>
            Have a deletion certificate?{' '}
            <Link className="font-medium text-primary hover:underline" href="/deletion-certificates/verify">
              Verify it
            </Link>
            .
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
