'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Search, ShieldOff, Target, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useDeferredValue, useEffect, useState } from 'react';
import { toast } from 'sonner';

import {
  DEAL_STAGE_LABELS,
  dealStageSchema,
  type DealListItem,
  type DealPipelineSummary,
  type DealStage,
  type Paginated,
} from '@talentflow/types';
import { formatCurrency, formatDate } from '@talentflow/ui';

import { DealDialog } from '@/components/deals/deal-dialog';
import { PageHeader } from '@/components/shell/page-header';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DialogTrigger } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const PAGE_SIZE = 20;

const STAGE_VARIANT: Record<DealStage, BadgeProps['variant']> = {
  LEAD: 'muted',
  QUALIFIED: 'info',
  PROPOSAL: 'info',
  NEGOTIATION: 'warning',
  WON: 'success',
  LOST: 'destructive',
};

type DealState = 'open' | 'won' | 'lost' | 'all';
type DealSortField = 'updatedAt' | 'createdAt' | 'expectedCloseDate' | 'valueCents' | 'name';
const SORT_FIELDS = new Set<string>(['updatedAt', 'createdAt', 'expectedCloseDate', 'valueCents', 'name']);

function money(cents: number, currency: string): string {
  return formatCurrency({ amount: cents / 100, currency, maximumFractionDigits: 0 });
}

/**
 * Business development: client work being pursued, from lead to won or lost.
 * Each row's weighted value feeds the pipeline-value metrics.
 */
export default function DealsPage() {
  // `useSearchParams` needs a Suspense boundary for the static prerender.
  return (
    <Suspense fallback={null}>
      <DealsView />
    </Suspense>
  );
}

function DealsView() {
  const { has, tenant } = useSession();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();

  const canRead = has('deal:read');
  const canCreate = has('deal:create');
  const canUpdate = has('deal:update');
  const canDelete = has('deal:delete');

  const [state, setState] = useState<DealState>('open');
  const [stage, setStage] = useState<'all' | DealStage>('all');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState<DealSortField>('updatedAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [editing, setEditing] = useState<DealListItem | null>(null);
  const [creating, setCreating] = useState(false);

  const deferredTerm = useDeferredValue(term.trim());
  const filters = {
    state,
    ...(stage === 'all' ? {} : { stage }),
    ...(deferredTerm ? { q: deferredTerm } : {}),
  };
  const query = { page, pageSize: PAGE_SIZE, sortBy, sortDir, ...filters };

  const deals = useQuery({
    queryKey: queryKeys.deals.list(query),
    queryFn: () => api.get<Paginated<DealListItem>>('/deals', { query }),
    enabled: canRead,
    staleTime: 20_000,
  });

  const summaryFilters = deferredTerm ? { q: deferredTerm } : {};
  const summary = useQuery({
    queryKey: queryKeys.deals.summary(summaryFilters),
    queryFn: () => api.get<DealPipelineSummary>('/deals/summary', { query: summaryFilters }),
    enabled: canRead,
    staleTime: 30_000,
  });

  // `/deals?deal=<id>` (a metric drill-down link) opens that deal.
  const linkedId = searchParams.get('deal');
  const linked = useQuery({
    queryKey: ['deals', 'detail', linkedId],
    queryFn: () => api.get<DealListItem>(`/deals/${linkedId}`),
    enabled: canRead && Boolean(linkedId),
  });
  useEffect(() => {
    if (linked.data) setEditing(linked.data);
  }, [linked.data]);

  const remove = useMutation({
    mutationFn: (id: string) => api.delete<{ deleted: true }>(`/deals/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.deals.all });
      toast.success('Deal deleted');
    },
    onError: (error: unknown) => {
      toast.error(error instanceof Error ? error.message : 'Could not delete the deal');
    },
  });

  const currency = summary.data?.currency ?? tenant?.currency ?? 'USD';
  const items = deals.data?.items ?? [];
  const meta = deals.data?.meta;
  const isFiltered = state !== 'open' || stage !== 'all' || deferredTerm.length > 0;

  const columns: DataTableColumn<DealListItem>[] = [
    {
      id: 'name',
      header: 'Deal',
      sortable: true,
      cell: (deal) => (
        <div className="min-w-0 space-y-0.5">
          <p className="truncate text-sm font-medium">{deal.name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {deal.client ? (
              <Link href={`/clients/${deal.client.id}`} className="hover:text-primary hover:underline">
                {deal.client.name}
              </Link>
            ) : (
              'No client yet'
            )}
            {deal.contact ? ` · ${deal.contact.fullName}` : ''}
          </p>
        </div>
      ),
    },
    {
      id: 'stage',
      header: 'Stage',
      cell: (deal) => <Badge variant={STAGE_VARIANT[deal.stage]}>{DEAL_STAGE_LABELS[deal.stage]}</Badge>,
    },
    {
      id: 'valueCents',
      header: 'Value',
      sortable: true,
      cell: (deal) => (
        <span className="whitespace-nowrap text-xs">
          {money(deal.valueCents, deal.currency)}
          <span className="block text-2xs text-muted-foreground">
            {deal.effectiveProbability}% · {money(deal.weightedValueCents, deal.currency)} weighted
          </span>
        </span>
      ),
    },
    {
      id: 'expectedCloseDate',
      header: 'Close',
      sortable: true,
      className: 'hidden md:table-cell',
      headClassName: 'hidden md:table-cell',
      cell: (deal) => {
        const date = deal.closedAt ?? deal.expectedCloseDate;
        return date ? (
          <span className="whitespace-nowrap text-xs">
            {formatDate(date, 'DD MMM YYYY', tenant?.timezone)}
            <span className="block text-2xs text-muted-foreground">{deal.closedAt ? 'Closed' : 'Expected'}</span>
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        );
      },
    },
    {
      id: 'owner',
      header: 'Owner',
      className: 'hidden lg:table-cell',
      headClassName: 'hidden lg:table-cell',
      cell: (deal) => (
        <span className="truncate text-xs">{deal.owner?.fullName ?? <span className="text-muted-foreground">Unassigned</span>}</span>
      ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      cell: (deal) => (
        <div className="flex items-center justify-end gap-1">
          {canUpdate ? (
            <Button variant="ghost" size="icon-sm" aria-label={`Edit ${deal.name}`} onClick={() => setEditing(deal)}>
              <Pencil className="size-4" aria-hidden="true" />
            </Button>
          ) : null}
          {canDelete ? (
            <ConfirmDialog
              destructive
              title="Delete this deal?"
              description="It disappears from the pipeline and from business-development metrics."
              confirmLabel="Delete deal"
              trigger={
                <DialogTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label={`Delete ${deal.name}`} disabled={remove.isPending}>
                    <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                  </Button>
                </DialogTrigger>
              }
              onConfirm={() => remove.mutateAsync(deal.id).then(() => undefined)}
            />
          ) : null}
        </div>
      ),
    },
  ];

  if (!canRead) {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <PageHeader title="Deals" description="Client work your team is pursuing." />
        <EmptyState
          icon={ShieldOff}
          title="You do not have access to deals"
          description="Ask a workspace administrator for the “View deals” permission."
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <PageHeader
        title="Deals"
        description="Client work your team is pursuing, from first lead to signed."
        actions={
          canCreate ? (
            <Button onClick={() => setCreating(true)}>
              <Plus className="size-4" aria-hidden="true" />
              New deal
            </Button>
          ) : null
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Open deals" value={summary.data ? String(summary.data.openCount) : undefined} />
        <Tile label="Open value" value={summary.data ? money(summary.data.openValueCents, currency) : undefined} />
        <Tile
          label="Weighted pipeline"
          value={summary.data ? money(summary.data.weightedOpenValueCents, currency) : undefined}
        />
        <Tile
          label="Win rate"
          value={
            summary.data
              ? summary.data.winRate === null
                ? '—'
                : `${Math.round(summary.data.winRate * 100)}%`
              : undefined
          }
        />
      </div>

      {summary.data ? (
        <Card>
          <CardContent className="py-4">
            <ol className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Deals by stage">
              {summary.data.stages.map((row) => (
                <li key={row.stage}>
                  <button
                    type="button"
                    onClick={() => {
                      setStage(row.stage);
                      setState('all');
                      setPage(1);
                    }}
                    className="w-full rounded-md border border-border px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="block text-2xs uppercase tracking-wide text-muted-foreground">
                      {DEAL_STAGE_LABELS[row.stage]}
                    </span>
                    <span className="block text-sm font-semibold">{row.count}</span>
                    <span className="block text-2xs text-muted-foreground">{money(row.valueCents, currency)}</span>
                  </button>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      ) : null}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="relative lg:w-72">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={term}
            onChange={(event) => {
              setTerm(event.target.value);
              setPage(1);
            }}
            placeholder="Search deals or clients"
            aria-label="Search deals"
            className="pl-9"
          />
        </div>
        <Select
          value={state}
          onValueChange={(value) => {
            setState(value as DealState);
            setPage(1);
          }}
        >
          <SelectTrigger className="lg:w-40" aria-label="Filter by state">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="won">Won</SelectItem>
            <SelectItem value="lost">Lost</SelectItem>
            <SelectItem value="all">All deals</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={stage}
          onValueChange={(value) => {
            setStage(value as 'all' | DealStage);
            setPage(1);
          }}
        >
          <SelectTrigger className="lg:w-44" aria-label="Filter by stage">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All stages</SelectItem>
            {dealStageSchema.options.map((option) => (
              <SelectItem key={option} value={option}>
                {DEAL_STAGE_LABELS[option]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <DataTable
        columns={columns}
        rows={items}
        getRowId={(deal) => deal.id}
        isPending={deals.isPending}
        isError={deals.isError}
        error={deals.error}
        onRetry={() => void deals.refetch()}
        sortBy={sortBy}
        sortDir={sortDir}
        onSortChange={(id, dir) => {
          if (!SORT_FIELDS.has(id)) return;
          setSortBy(id as DealSortField);
          setSortDir(dir);
          setPage(1);
        }}
        empty={
          <EmptyState
            icon={Target}
            title={isFiltered ? 'No deals match those filters' : 'No open deals'}
            description={
              isFiltered ? 'Clear the filters or pick another stage.' : 'Log a lead to start tracking new business.'
            }
            action={
              isFiltered ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setState('open');
                    setStage('all');
                    setTerm('');
                    setPage(1);
                  }}
                >
                  Clear filters
                </Button>
              ) : canCreate ? (
                <Button size="sm" onClick={() => setCreating(true)}>
                  New deal
                </Button>
              ) : null
            }
          />
        }
      />

      {meta && meta.total > 0 ? (
        <div className="flex flex-col items-center justify-between gap-3 sm:flex-row">
          <p className="text-xs text-muted-foreground">
            Showing {(meta.page - 1) * meta.pageSize + 1}–{Math.min(meta.page * meta.pageSize, meta.total)} of{' '}
            {meta.total} deal{meta.total === 1 ? '' : 's'}
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((value) => Math.max(1, value - 1))}
              disabled={!meta.hasPrevious || deals.isFetching}
            >
              Previous
            </Button>
            <span className="text-xs text-muted-foreground">
              Page {meta.page} of {Math.max(1, meta.pageCount)}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((value) => value + 1)}
              disabled={!meta.hasNext || deals.isFetching}
            >
              Next
            </Button>
          </div>
        </div>
      ) : null}

      <DealDialog
        deal={editing}
        open={creating || editing !== null}
        onOpenChange={(open) => {
          if (open) return;
          setCreating(false);
          setEditing(null);
        }}
      />
    </div>
  );
}

function Tile({ label, value }: { label: string; value: string | undefined }) {
  return (
    <Card>
      <CardContent className="space-y-0.5 py-5">
        <p className="text-2xs uppercase tracking-wide text-muted-foreground">{label}</p>
        {value === undefined ? <Skeleton className="h-6 w-16" /> : <p className="text-lg font-semibold">{value}</p>}
      </CardContent>
    </Card>
  );
}
