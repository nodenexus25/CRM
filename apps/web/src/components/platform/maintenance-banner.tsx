'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Wrench } from 'lucide-react';
import { useEffect } from 'react';

import type { PlatformStatus } from '@talentflow/types';

import { MAINTENANCE_EVENT, api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short', dateStyle: 'medium' });

/**
 * Platform maintenance, as members see it: a banner in read-only mode, a
 * screen in full mode. Polls the public status every minute and re-checks at
 * once when any request answers 503 `MAINTENANCE`. Platform staff are not
 * blocked by maintenance, so they get the banner only.
 */
export function MaintenanceBanner() {
  const queryClient = useQueryClient();
  const { user } = useSession();
  const status = useQuery({
    queryKey: queryKeys.platform.status,
    queryFn: () => api.get<PlatformStatus>('/status'),
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: false,
  });

  useEffect(() => {
    const onMaintenance = () => void queryClient.invalidateQueries({ queryKey: queryKeys.platform.status });
    window.addEventListener(MAINTENANCE_EVENT, onMaintenance);
    return () => window.removeEventListener(MAINTENANCE_EVENT, onMaintenance);
  }, [queryClient]);

  const state = status.data?.maintenance;
  if (!state || state.mode === 'off') return null;

  const until = state.until ? ` Expected back ${timeFormat.format(new Date(state.until))}.` : '';
  const message =
    state.message ||
    (state.mode === 'read_only'
      ? 'TalentFlow is in read-only maintenance: you can view everything, but changes are paused.'
      : 'TalentFlow is down for scheduled maintenance.');

  if (state.mode === 'full' && !user?.isSuperAdmin) {
    return (
      <div role="alertdialog" aria-modal="true" aria-labelledby="maintenance-title" data-testid="maintenance-screen" className="fixed inset-0 z-[60] flex items-center justify-center bg-background/95 p-6 backdrop-blur-sm">
        <div className="max-w-md space-y-3 text-center">
          <Wrench className="mx-auto size-10 text-primary" aria-hidden="true" />
          <h2 id="maintenance-title" className="text-xl font-semibold">
            Back shortly
          </h2>
          <p className="text-sm text-muted-foreground">
            {message}
            {until}
          </p>
          <p className="text-xs text-muted-foreground">This page checks again every minute. Your data is safe.</p>
        </div>
      </div>
    );
  }

  return (
    <div role="status" data-testid="maintenance-banner" className="flex flex-wrap items-center gap-2 border-b border-warning/35 bg-warning/10 px-4 py-2 text-sm sm:px-6 lg:px-8">
      <Wrench className="size-4 text-warning" aria-hidden="true" />
      <span className="font-medium">{message}</span>
      {until ? <span className="text-muted-foreground">{until.trim()}</span> : null}
      {user?.isSuperAdmin ? <span className="ml-auto text-xs text-muted-foreground">Platform staff are not blocked.</span> : null}
    </div>
  );
}
