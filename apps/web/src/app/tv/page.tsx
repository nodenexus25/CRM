'use client';

import { useQuery } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';

import { PERIOD_LABELS, type DashboardDetail } from '@talentflow/types';

import { effectiveFilters, StaticGrid, useAllowedScopes } from '@/components/dashboards/dashboard-view';
import { useMetricCatalogue } from '@/components/dashboards/metrics-client';
import { WidgetRenderer } from '@/components/dashboards/widget-renderer';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const REFRESH_MS = 60_000;

/**
 * TV mode: one dashboard full-screen with no app chrome, refreshing every
 * minute, for a wall screen. Still signed in and still scoped to the viewer.
 */
export default function TvPage() {
  return (
    <Suspense fallback={null}>
      <TvView />
    </Suspense>
  );
}

function TvView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, tenant, isPending } = useSession();
  const allowedScopes = useAllowedScopes();
  const id = searchParams.get('d');
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!isPending && !user) router.replace('/login');
  }, [isPending, user, router]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const catalogue = useMetricCatalogue(Boolean(user));
  const catalogueMap = useMemo(() => new Map((catalogue.data ?? []).map((metric) => [metric.id, metric])), [catalogue.data]);
  const dashboard = useQuery({
    queryKey: id ? queryKeys.dashboards.detail(id) : queryKeys.dashboards.home,
    queryFn: () => api.get<DashboardDetail>(id ? `/dashboards/${encodeURIComponent(id)}` : '/dashboards/home'),
    enabled: Boolean(user),
    refetchInterval: REFRESH_MS,
  });

  if (!user || !tenant) return null;
  const detail = dashboard.data;
  const filters = detail ? effectiveFilters(detail.filters, allowedScopes) : null;

  return (
    <main className="min-h-dvh bg-background p-6">
      <header className="mb-5 flex items-baseline justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{detail?.name ?? 'Dashboard'}</h1>
          <p className="text-sm text-muted-foreground">
            {tenant.name}
            {filters ? ` · ${PERIOD_LABELS[filters.period]}` : ''}
          </p>
        </div>
        <p className="text-sm tabular-nums text-muted-foreground" aria-live="off">
          {now.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: tenant.timezone })}
        </p>
      </header>
      {dashboard.isError ? (
        <p className="text-sm">{describeApiError(dashboard.error, 'This dashboard could not be loaded.')}</p>
      ) : !detail || !filters ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <StaticGrid
          widgets={detail.widgets.filter((widget) => widget.listSource !== 'my_day')}
          render={(widget) => (
            <WidgetRenderer
              widget={widget}
              filters={filters}
              catalogue={catalogueMap}
              onDrill={() => undefined}
              refetchMs={REFRESH_MS}
            />
          )}
        />
      )}
    </main>
  );
}
