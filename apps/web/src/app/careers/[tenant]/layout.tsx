import type { Metadata } from 'next';

export const metadata: Metadata = { robots: { index: true, follow: true } };

/** Public careers pages (Phase 6 / Module 3): no app shell, the workspace's own brand. */
export default function CareersLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-dvh bg-background">{children}</div>;
}
