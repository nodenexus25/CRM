'use client';

import { useQuery } from '@tanstack/react-query';
import { LockKeyhole } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import type { PortalSession } from '@talentflow/types';

import { CandidatePortal } from '@/components/portal/candidate-portal';
import { ClientPortal } from '@/components/portal/client-portal';
import { PORTAL_TOKEN_KEY, portalApi } from '@/components/portal/portal-api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { describeApiError } from '@/lib/api-error';

/**
 * The portal a magic link opens. The token arrives in the URL fragment
 * (`/portal#token=tfp_…`), which the browser never sends to a server; it is
 * moved into this tab's session storage and the fragment is cleared, so it is
 * not left in the address bar, history or a bookmark.
 */
export default function PortalPage() {
  const [token, setToken] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    const fromHash = new URLSearchParams(window.location.hash.slice(1)).get('token');
    if (fromHash) {
      sessionStorage.setItem(PORTAL_TOKEN_KEY, fromHash);
      window.history.replaceState(null, '', window.location.pathname);
    }
    setToken(fromHash ?? sessionStorage.getItem(PORTAL_TOKEN_KEY));
  }, []);

  const client = useMemo(() => (token ? portalApi(token) : null), [token]);
  const session = useQuery({
    queryKey: ['portal', 'session', token],
    queryFn: () => (client as NonNullable<typeof client>).get<PortalSession>('/session'),
    enabled: Boolean(client),
    retry: false,
  });

  const signOut = () => {
    sessionStorage.removeItem(PORTAL_TOKEN_KEY);
    setToken(null);
  };

  if (token === undefined || (client && session.isLoading)) {
    return (
      <main className="mx-auto max-w-4xl space-y-4 p-6">
        <Skeleton className="h-12 w-64" />
        <Skeleton className="h-96" />
      </main>
    );
  }

  if (!client || session.isError || !session.data) {
    return (
      <main className="mx-auto flex max-w-md flex-col items-center p-6 pt-24">
        <Card className="w-full">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <LockKeyhole className="h-4 w-4" aria-hidden />
              This link does not work
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>{session.isError ? describeApiError(session.error) : 'Open the portal from the link in your email.'}</p>
            <p>Portal links expire for your privacy. Ask your recruiter for a new one, or request one from the careers page you applied on.</p>
          </CardContent>
        </Card>
      </main>
    );
  }

  const { workspace } = session.data;
  return (
    <main className="mx-auto max-w-4xl space-y-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4" style={workspace.brandColor ? { borderColor: workspace.brandColor } : undefined}>
        <div className="flex items-center gap-3">
          {workspace.logoUrl ? <img src={workspace.logoUrl} alt="" className="h-9 w-9 rounded object-contain" /> : null}
          <div>
            <p className="text-sm text-muted-foreground">{workspace.name}</p>
            <h1 className="text-xl font-semibold">
              {session.data.kind === 'CANDIDATE' ? 'Candidate portal' : 'Client portal'} · {session.data.name}
            </h1>
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span>Link valid until {new Date(session.data.expiresAt).toLocaleDateString()}</span>
          <Button variant="outline" size="sm" onClick={signOut}>
            Close
          </Button>
        </div>
      </header>
      {session.data.kind === 'CANDIDATE' ? <CandidatePortal client={client} /> : <ClientPortal client={client} />}
    </main>
  );
}
