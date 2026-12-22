import type { Metadata } from 'next';
import { Suspense } from 'react';

import { WorkspaceSignIn } from '@/components/auth/workspace-sign-in';
import { LoadingState } from '@/components/ui/spinner';

export const metadata: Metadata = { title: 'Sign in to your workspace' };

/**
 * A workspace's own sign-in page: `{slug}.talentflow.app` is rewritten here by
 * the middleware, and `/w/{slug}` reaches it directly (no wildcard DNS needed).
 */
export default async function WorkspaceSignInPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return (
    <Suspense fallback={<LoadingState label="Loading sign-in…" />}>
      <WorkspaceSignIn slug={slug.toLowerCase()} />
    </Suspense>
  );
}
