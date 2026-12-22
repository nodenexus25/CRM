'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BarChart3, CalendarClock, EyeOff, FileDown, Lock, Pin, PinOff, Plus, Search, Share2 } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { BUILDER_CATALOGUE, REPORT_CATEGORIES, type SavedReportItem, type StandardReportSummary } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

/** The standard report library, grouped by what each report answers. */
export function ReportLibrary() {
  const { has } = useSession();
  const canView = has('report:view_own') || has('report:view_team') || has('report:view_all');
  const canBuild = has('report:build');
  const [search, setSearch] = useState('');
  const queryClient = useQueryClient();

  const saved = useQuery({
    queryKey: queryKeys.savedReports.list,
    queryFn: () => api.get<SavedReportItem[]>('/saved-reports'),
    enabled: canView || canBuild,
  });
  const pin = useMutation({
    mutationFn: (report: SavedReportItem) =>
      report.pinned ? api.delete<SavedReportItem>(`/saved-reports/${report.id}/pin`) : api.put<SavedReportItem>(`/saved-reports/${report.id}/pin`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.savedReports.all }),
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not pin the report')),
  });
  const savedItems = (saved.data ?? []).filter((report) => {
    const needle = search.trim().toLowerCase();
    return !needle || report.name.toLowerCase().includes(needle) || (report.description ?? '').toLowerCase().includes(needle);
  });

  const reports = useQuery({
    queryKey: queryKeys.reports.list,
    queryFn: () => api.get<StandardReportSummary[]>('/reports'),
    enabled: canView,
    staleTime: 5 * 60_000,
  });

  const grouped = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const items = (reports.data ?? []).filter(
      (report) => !needle || report.name.toLowerCase().includes(needle) || report.description.toLowerCase().includes(needle),
    );
    return REPORT_CATEGORIES.map((category) => ({
      category,
      items: items.filter((report) => report.category === category),
    })).filter((group) => group.items.length > 0);
  }, [reports.data, search]);

  if (!canView && !canBuild) {
    return (
      <EmptyState
        icon={Lock}
        title="Reports are not part of your role"
        description="Ask a workspace admin for report access."
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reports"
        description="Standard reports on activity, pipeline, clients and revenue. Every number opens the records behind it."
        actions={
          <div className="flex gap-2">
            <Button asChild variant="outline">
              <Link href="/dashboard">
                <BarChart3 className="size-4" aria-hidden="true" />
                Dashboards
              </Link>
            </Button>
            {has('report:schedule') || has('report:view_all') ? (
              <Button asChild variant="outline">
                <Link href="/reports/schedules">
                  <CalendarClock className="size-4" aria-hidden="true" />
                  Schedules
                </Link>
              </Button>
            ) : null}
            {has('report:export') ? (
              <Button asChild variant="outline">
                <Link href="/reports/exports">
                  <FileDown className="size-4" aria-hidden="true" />
                  Exports
                </Link>
              </Button>
            ) : null}
            {canBuild ? (
              <Button asChild>
                <Link href="/reports/builder">
                  <Plus className="size-4" aria-hidden="true" />
                  Build a report
                </Link>
              </Button>
            ) : null}
          </div>
        }
      />

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Find a report"
          aria-label="Find a report"
          className="pl-8"
        />
      </div>

      {savedItems.length > 0 ? (
        <section aria-labelledby="reports-custom" className="space-y-3">
          <h2 id="reports-custom" className="text-sm font-semibold text-muted-foreground">
            Custom reports
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {savedItems.map((report) => (
              <li key={report.id} className="relative">
                <Link
                  href={`/reports/builder?id=${report.id}`}
                  className="group flex h-full flex-col gap-2 rounded-lg border bg-card p-4 pr-12 transition-colors hover:border-primary/50 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <h3 className="font-medium">{report.name}</h3>
                  <p className="line-clamp-2 text-sm text-muted-foreground">
                    {report.description || `${BUILDER_CATALOGUE[report.entity]?.label ?? report.entity}${report.owner ? ` · by ${report.isOwner ? 'you' : report.owner.name}` : ''}`}
                  </p>
                  {report.visibility === 'workspace' ? (
                    <Badge variant="outline" className="w-fit gap-1">
                      <Share2 className="size-3" aria-hidden="true" />
                      Shared with the workspace
                    </Badge>
                  ) : null}
                </Link>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="absolute right-2 top-2"
                  aria-label={report.pinned ? `Unpin ${report.name}` : `Pin ${report.name}`}
                  aria-pressed={report.pinned}
                  onClick={() => pin.mutate(report)}
                >
                  {report.pinned ? <PinOff className="size-4" aria-hidden="true" /> : <Pin className="size-4" aria-hidden="true" />}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {!canView ? null : reports.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-28" />
          ))}
        </div>
      ) : grouped.length === 0 ? (
        <p className="text-sm text-muted-foreground">No report matches “{search}”.</p>
      ) : (
        grouped.map((group) => (
          <section key={group.category} aria-labelledby={`reports-${group.category}`} className="space-y-3">
            <h2 id={`reports-${group.category}`} className="text-sm font-semibold text-muted-foreground">
              {group.category}
            </h2>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {group.items.map((report) => (
                <li key={report.key}>
                  <ReportCard report={report} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function ReportCard({ report }: { report: StandardReportSummary }) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-medium">{report.name}</h3>
        {report.available ? (
          <ArrowRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
        ) : (
          <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
      </div>
      <p className="line-clamp-2 text-sm text-muted-foreground">{report.description}</p>
      {!report.available ? (
        <Badge variant="secondary" className="w-fit">
          Needs revenue access
        </Badge>
      ) : report.partial ? (
        <Badge variant="outline" className="w-fit gap-1">
          <EyeOff className="size-3" aria-hidden="true" />
          Some columns hidden
        </Badge>
      ) : null}
    </>
  );

  if (!report.available) {
    return <div className="flex h-full flex-col gap-2 rounded-lg border bg-muted/30 p-4 opacity-80">{body}</div>;
  }
  return (
    <Link
      href={`/reports/${report.key}`}
      className="group flex h-full flex-col gap-2 rounded-lg border bg-card p-4 transition-colors hover:border-primary/50 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {body}
    </Link>
  );
}
