'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';

import type { PlatformMetricsSummary } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

import { formatPercent, formatUsd, formatWhen, QueryState, StatTile } from './console-ui';

const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** SaaS metrics: MRR and its movements, ARR, NRR, churn, trial conversion, ARPA, AI cost. */
export function PlatformOverview() {
  const queryClient = useQueryClient();
  const metrics = useQuery({
    queryKey: queryKeys.admin.metrics,
    queryFn: () => api.get<PlatformMetricsSummary>('/admin/metrics'),
  });
  const refresh = useMutation({
    mutationFn: () => api.post<{ tenants: number; month: string }>('/admin/metrics/refresh'),
    onSuccess: (result) => {
      toast.success(`Recomputed ${result.tenants} workspace${result.tenants === 1 ? '' : 's'}`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.admin.metrics });
      void queryClient.invalidateQueries({ queryKey: queryKeys.admin.tenantsAll });
    },
    onError: (error) => toast.error(describeApiError(error, 'Could not recompute')),
  });

  const data = metrics.data;
  const months = data ? [...data.months].reverse() : [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Platform overview"
        description={
          data?.computedAt
            ? `From the monthly snapshots, last written ${formatWhen(data.computedAt)}. Non-USD subscriptions are converted at fixed rates.`
            : 'From the monthly snapshots the nightly rollup writes.'
        }
        breadcrumbs={[{ label: 'Platform' }, { label: 'Overview' }]}
        actions={
          <Button variant="outline" onClick={() => refresh.mutate()} loading={refresh.isPending}>
            <RefreshCw className="size-4" aria-hidden="true" />
            Recompute now
          </Button>
        }
      />

      <QueryState isPending={metrics.isPending} error={metrics.error}>
        {data ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="platform-kpis">
              <StatTile label="MRR" value={formatUsd(data.current.mrrUsdCents)} hint={`ARR ${formatUsd(data.current.arrUsdCents)}`} />
              <StatTile label="Paying workspaces" value={data.current.payingTenants} hint={`${data.current.trialingTenants} trialing · ${data.current.pastDueTenants} past due · ${data.current.totalTenants} total`} />
              <StatTile label="Net revenue retention (12 mo)" value={formatPercent(data.current.nrr12)} />
              <StatTile label="Trial conversion (90 days)" value={formatPercent(data.current.trialConversion90d)} />
            </div>

            <div className="rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Month</TableHead>
                    <TableHead className="text-right">MRR</TableHead>
                    <TableHead className="text-right">New</TableHead>
                    <TableHead className="text-right">Expansion</TableHead>
                    <TableHead className="text-right">Contraction</TableHead>
                    <TableHead className="text-right">Churned</TableHead>
                    <TableHead className="text-right">Paying</TableHead>
                    <TableHead className="text-right">ARPA</TableHead>
                    <TableHead className="text-right">NRR</TableHead>
                    <TableHead className="text-right">Logo churn</TableHead>
                    <TableHead className="text-right">Trials → paid</TableHead>
                    <TableHead className="text-right">AI cost</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {months.map((month) => (
                    <TableRow key={month.month}>
                      <TableCell className="whitespace-nowrap font-medium">{monthLabel(month.month)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatUsd(month.mrrUsdCents)}</TableCell>
                      <TableCell className="text-right tabular-nums text-success">{month.newUsdCents ? `+${formatUsd(month.newUsdCents)}` : '—'}</TableCell>
                      <TableCell className="text-right tabular-nums text-success">{month.expansionUsdCents ? `+${formatUsd(month.expansionUsdCents)}` : '—'}</TableCell>
                      <TableCell className="text-right tabular-nums text-warning">{month.contractionUsdCents ? `−${formatUsd(month.contractionUsdCents)}` : '—'}</TableCell>
                      <TableCell className="text-right tabular-nums text-destructive">{month.churnedUsdCents ? `−${formatUsd(month.churnedUsdCents)}` : '—'}</TableCell>
                      <TableCell className="text-right tabular-nums">{month.payingTenants}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatUsd(month.arpaUsdCents)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatPercent(month.nrr)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatPercent(month.logoChurnRate)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {month.trialsStarted ? `${month.trialsConverted}/${month.trialsStarted}` : '—'}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatUsd(month.aiCostUsdCents)}
                        {month.aiCostShare !== null ? <span className="ml-1 text-xs text-muted-foreground">({formatPercent(month.aiCostShare)})</span> : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        ) : null}
      </QueryState>
    </div>
  );
}
