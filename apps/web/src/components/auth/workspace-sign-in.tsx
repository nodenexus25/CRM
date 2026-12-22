'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';

import type { PublicWorkspace } from '@talentflow/types';

import { LoginForm } from '@/components/auth/login-form';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { LoadingState } from '@/components/ui/spinner';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { env } from '@/lib/env';

export function WorkspaceSignIn({ slug }: { slug: string }) {
  const workspace = useQuery({
    queryKey: ['auth', 'workspace', slug] as const,
    queryFn: () =>
      api.get<PublicWorkspace>(`/auth/workspaces/${encodeURIComponent(slug)}`, { skipAuthRetry: true }),
    retry: false,
    staleTime: 5 * 60_000,
  });

  if (workspace.isPending) return <LoadingState label="Loading sign-in…" />;

  if (workspace.isError) {
    const missing = workspace.error instanceof ApiError && workspace.error.status === 404;
    return (
      <div className="space-y-6">
        <header className="space-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight">
            {missing ? 'Workspace not found' : 'Sign-in is unavailable'}
          </h1>
        </header>
        <Alert variant="destructive">
          <AlertDescription>
            {missing
              ? `There is no workspace at “${slug}”. Check the address with your administrator.`
              : 'We could not load this workspace. Try again in a moment.'}
          </AlertDescription>
        </Alert>
        <p className="text-center text-sm text-muted-foreground">
          <Link href="/login" className="font-medium text-primary hover:underline">
            Sign in with your email instead
          </Link>
        </p>
      </div>
    );
  }

  const { name, logoUrl, brandColor } = workspace.data;
  return (
    <div className="space-y-6" data-testid="workspace-sign-in">
      <header className="space-y-3">
        <div className="flex items-center gap-3">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- tenant logo from storage, any host
            <img src={logoUrl} alt="" className="size-10 rounded-lg object-contain" />
          ) : (
            <span
              aria-hidden="true"
              className="flex size-10 items-center justify-center rounded-lg text-lg font-semibold text-white"
              style={{ backgroundColor: brandColor }}
            >
              {name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Sign in to {name}</h1>
            <p className="text-sm text-muted-foreground">{slug}.{env.rootDomain}</p>
          </div>
        </div>
      </header>

      <LoginForm workspaceSlug={slug} />

      <p className="text-center text-sm text-muted-foreground">
        Not your workspace?{' '}
        <Link href="/login" className="font-medium text-primary hover:underline">
          Sign in elsewhere
        </Link>
      </p>
    </div>
  );
}
