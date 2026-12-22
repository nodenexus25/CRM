'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import type { DeliverabilityReport } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { dateOnly, formatPercent, QueryState, StatTile } from './console-ui';

const WINDOWS = [7, 30, 90] as const;

/** Outbound email health across every workspace. Bounce rates above 5% put the sending domain at risk. */
export function DeliverabilityReportView() {
  const [days, setDays] = useState<(typeof WINDOWS)[number]>(30);
  const report = useQuery({
    queryKey: queryKeys.admin.deliverability(days),
    queryFn: () => api.get<DeliverabilityReport>('/admin/deliverability', { query: { days } }),
  });
  const data = report.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Deliverability"
        description="Email workspaces sent to candidates and contacts. Keep the bounce rate under 2%; above 5% providers start throttling."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Deliverability' }]}
        actions={
          <div className="flex gap-1" role="group" aria-label="Window">
            {WINDOWS.map((value) => (
              <Button key={value} size="sm" variant={days === value ? 'default' : 'outline'} aria-pressed={days === value} onClick={() => setDays(value)}>
                {value} days
              </Button>
            ))}
          </div>
        }
      />
      <QueryState isPending={report.isPending} error={report.error}>
        {data ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatTile label="Sent" value={data.totals.sent.toLocaleString()} />
              <StatTile label="Bounce rate" value={formatPercent(data.bounceRate, 2)} hint={`${data.totals.bounced.toLocaleString()} bounced`} />
              <StatTile label="Failed to send" value={data.totals.failed.toLocaleString()} />
              <StatTile label="Opt-outs" value={data.totals.optOuts.toLocaleString()} hint={`System email queue: ${data.emailQueue.waiting} waiting, ${data.emailQueue.failed} failed`} />
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <section aria-label="By workspace" className="space-y-2">
                <h2 className="text-base font-semibold">Workspaces with the most bounces</h2>
                {!data.topTenants.length ? (
                  <EmptyState title="No outbound email" description="Nothing was sent in this window." />
                ) : (
                  <div className="rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Workspace</TableHead>
                          <TableHead className="text-right">Sent</TableHead>
                          <TableHead className="text-right">Bounced</TableHead>
                          <TableHead className="text-right">Rate</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.topTenants.map((row) => (
                          <TableRow key={row.tenantId}>
                            <TableCell>{row.tenantName}</TableCell>
                            <TableCell className="text-right tabular-nums">{row.sent}</TableCell>
                            <TableCell className="text-right tabular-nums">{row.bounced}</TableCell>
                            <TableCell className={`text-right tabular-nums ${row.bounceRate > 0.05 ? 'text-destructive' : ''}`}>{formatPercent(row.bounceRate, 2)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </section>
              <section aria-label="By day" className="space-y-2">
                <h2 className="text-base font-semibold">By day</h2>
                <div className="max-h-96 overflow-y-auto rounded-lg border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Day</TableHead>
                        <TableHead className="text-right">Sent</TableHead>
                        <TableHead className="text-right">Bounced</TableHead>
                        <TableHead className="text-right">Failed</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {[...data.daily].reverse().map((row) => (
                        <TableRow key={row.day}>
                          <TableCell>{dateOnly.format(new Date(`${row.day}T00:00:00Z`))}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.sent}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.bounced}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.failed}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </section>
            </div>
          </>
        ) : null}
      </QueryState>
    </div>
  );
}
