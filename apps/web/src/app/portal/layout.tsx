import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Portal', robots: { index: false, follow: false }, referrer: 'no-referrer' };

/** Candidate and client portals (Phase 6 / Module 6): no app shell, never indexed. */
export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-dvh bg-muted/30">{children}</div>;
}
