'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Copy, Pencil, Plus, Target, Trash2, UsersRound } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  GOAL_PERIOD_LABELS,
  GOAL_PERIODS,
  GOAL_STATUS_LABELS,
  formatMetricValue,
  type GoalBulkResult,
  type GoalItem,
  type GoalListResponse,
  type GoalPeriod,
  type GoalStatus,
} from '@talentflow/types';
import { cn } from '@talentflow/ui';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DialogTrigger } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

import { GoalDialog, GoalTargetDialog } from './goal-dialog';

const STATUS_VARIANT: Record<GoalStatus, 'success' | 'warning' | 'destructive' | 'muted' | 'info'> = {
  achieved: 'success',
  on_track: 'success',
  at_risk: 'warning',
  behind: 'destructive',
  missed: 'destructive',
  not_started: 'muted',
};

function todayKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Moves a `YYYY-MM-DD` key by one period (calendar arithmetic on the key itself). */
export function stepDate(key: string, period: GoalPeriod, direction: 1 | -1): string {
  const [year, month, day] = key.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (period === 'week') date.setUTCDate(date.getUTCDate() + 7 * direction);
  else {
    // Step from the 1st so 31 Jan + 1 month is February, not March.
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + (period === 'month' ? 1 : period === 'quarter' ? 3 : 12) * direction);
  }
  return date.toISOString().slice(0, 10);
}

/**
 * Goals for one period: the caller's own and everyone in their reporting
 * scope, with pace. Managers (`goal:manage`) set, bulk-assign, re-target,
 * remove and copy goals forward from here and from Settings → Goals.
 */
export function GoalsBoard({ settings = false }: { settings?: boolean }) {
  const { has } = useSession();
  const canManage = has('goal:manage');
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const period = (GOAL_PERIODS as readonly string[]).includes(searchParams.get('period') ?? '')
    ? (searchParams.get('period') as GoalPeriod)
    : 'month';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get('date') ?? '') ? searchParams.get('date')! : todayKey();
  const mine = searchParams.get('mine') === 'true' || (!canManage && !has('report:view_team') && !has('report:view_all'));

  const [dialog, setDialog] = useState<'single' | 'bulk' | null>(null);
  const [editing, setEditing] = useState<GoalItem | null>(null);

  const setParams = (next: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(next)) {
      if (value === null) params.delete(key);
      else params.set(key, value);
    }
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  const query = { period, date, mine };
  const goals = useQuery({
    queryKey: queryKeys.goals.list(query),
    queryFn: () => api.get<GoalListResponse>('/goals', { query }),
  });

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: queryKeys.goals.all });

  const remove = useMutation({
    mutationFn: (id: string) => api.delete<{ deleted: true }>(`/goals/${id}`),
    onSuccess: () => {
      invalidate();
      toast.success('Goal removed');
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not remove the goal')),
  });

  const copyForward = useMutation({
    mutationFn: () => api.post<GoalBulkResult & { periodStart: string }>('/goals/copy-forward', { period, date }),
    onSuccess: (result) => {
      invalidate();
      toast.success(
        result.created
          ? `Copied ${result.created} goal${result.created === 1 ? '' : 's'} into the next period${result.skipped ? ` (${result.skipped} already set)` : ''}`
          : 'Every goal already exists in the next period',
      );
      setParams({ date: result.periodStart.slice(0, 10) });
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not copy goals')),
  });

  const data = goals.data;
  const items = data?.items ?? [];
  const periodLabel = items[0]?.periodLabel;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Goals"
        description={
          settings
            ? 'Set targets for people and teams. Progress comes from the same numbers as dashboards and reports.'
            : 'Targets for you and the people you report on, with pace against the period so far.'
        }
        breadcrumbs={settings ? [{ label: 'Settings' }, { label: 'Goals' }] : undefined}
        actions={
          canManage ? (
            <div className="flex flex-wrap gap-2">
              <ConfirmDialog
                title="Copy these goals into the next period?"
                description="Every goal in this period is copied with the same target. Goals that already exist next period are left alone."
                confirmLabel="Copy goals"
                trigger={
                  <DialogTrigger asChild>
                    <Button variant="outline" disabled={items.length === 0 || copyForward.isPending}>
                      <Copy className="size-4" aria-hidden="true" />
                      Copy to next period
                    </Button>
                  </DialogTrigger>
                }
                onConfirm={() => copyForward.mutateAsync().then(() => undefined)}
              />
              <Button variant="outline" onClick={() => setDialog('bulk')}>
                <UsersRound className="size-4" aria-hidden="true" />
                Assign in bulk
              </Button>
              <Button onClick={() => setDialog('single')}>
                <Plus className="size-4" aria-hidden="true" />
                New goal
              </Button>
            </div>
          ) : undefined
        }
      />

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Goal filters">
        <Select value={period} onValueChange={(value) => setParams({ period: value })}>
          <SelectTrigger className="w-36" aria-label="Period">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {GOAL_PERIODS.map((key) => (
              <SelectItem key={key} value={key}>
                {GOAL_PERIOD_LABELS[key]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Previous period" onClick={() => setParams({ date: stepDate(date, period, -1) })}>
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Button>
          <span className="min-w-44 text-center text-sm font-medium" aria-live="polite">
            {periodLabel ?? `Period containing ${date}`}
          </span>
          <Button variant="ghost" size="icon-sm" aria-label="Next period" onClick={() => setParams({ date: stepDate(date, period, 1) })}>
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setParams({ date: null })}>
            Today
          </Button>
        </div>
        {canManage || has('report:view_team') || has('report:view_all') ? (
          <Select value={mine ? 'mine' : 'all'} onValueChange={(value) => setParams({ mine: value === 'mine' ? 'true' : null })}>
            <SelectTrigger className="w-44" aria-label="Whose goals">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everyone I can see</SelectItem>
              <SelectItem value="mine">My goals</SelectItem>
            </SelectContent>
          </Select>
        ) : null}
        {data ? <span className="ml-auto text-xs text-muted-foreground">Workspace clock: {data.timezone}</span> : null}
      </div>

      <Card>
        <CardContent className="p-0">
          {goals.isPending ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : goals.isError ? (
            <div className="p-6">
              <EmptyState icon={Target} title="Could not load goals" description={describeApiError(goals.error)} />
            </div>
          ) : items.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={Target}
                title="No goals in this period"
                description={
                  canManage
                    ? 'Set a goal for a person or a team, assign one to a whole role, or copy last period’s goals forward.'
                    : 'Nobody has set a goal for you in this period yet.'
                }
              />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Assignee</TableHead>
                  <TableHead>Metric</TableHead>
                  <TableHead className="w-[32%]">Progress</TableHead>
                  <TableHead className="text-right">Expected by now</TableHead>
                  <TableHead>Pace</TableHead>
                  {canManage ? (
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  ) : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <GoalRow
                    key={item.id}
                    item={item}
                    currency={data!.currency}
                    canManage={canManage}
                    onEdit={() => setEditing(item)}
                    onRemove={() => remove.mutateAsync(item.id).then(() => undefined)}
                  />
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {data?.hiddenCount ? (
        <p className="text-xs text-muted-foreground">
          {data.hiddenCount} goal{data.hiddenCount === 1 ? ' is' : 's are'} on revenue metrics and hidden: they need revenue reporting access.
        </p>
      ) : null}

      {dialog ? (
        <GoalDialog
          mode={dialog}
          period={period}
          date={date}
          onClose={() => setDialog(null)}
          onSaved={() => {
            invalidate();
            setDialog(null);
          }}
        />
      ) : null}
      {editing ? (
        <GoalTargetDialog
          goal={editing}
          currency={data?.currency ?? 'USD'}
          onClose={() => setEditing(null)}
          onSaved={() => {
            invalidate();
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function GoalRow({
  item,
  currency,
  canManage,
  onEdit,
  onRemove,
}: {
  item: GoalItem;
  currency: string;
  canManage: boolean;
  onEdit: () => void;
  onRemove: () => Promise<void>;
}) {
  const percent = Math.min(100, Math.round(item.attainment * 100));
  const expectedPercent = Math.min(100, Math.round(item.elapsed * 100));
  const fmt = (value: number) => formatMetricValue(value, item.unit, currency);
  return (
    <TableRow>
      <TableCell>
        <div className="font-medium">{item.assignee.name}</div>
        <div className="text-xs text-muted-foreground">{item.assignee.type === 'team' ? 'Team' : 'Person'}</div>
      </TableCell>
      <TableCell>{item.metricLabel}</TableCell>
      <TableCell>
        <div className="flex items-center justify-between text-xs tabular-nums">
          <span>
            <span className="font-semibold text-foreground">{fmt(item.actual)}</span> of {fmt(item.target)}
          </span>
          <span className="text-muted-foreground">{Math.round(item.attainment * 100)}%</span>
        </div>
        <div
          className="relative mt-1.5 h-2 rounded-full bg-muted"
          role="progressbar"
          aria-label={`${item.metricLabel} for ${item.assignee.name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div
            className={cn(
              'h-2 rounded-full',
              item.status === 'behind' || item.status === 'missed'
                ? 'bg-destructive'
                : item.status === 'at_risk'
                  ? 'bg-warning'
                  : 'bg-success',
            )}
            style={{ width: `${percent}%` }}
          />
          {item.status !== 'not_started' && expectedPercent < 100 ? (
            <div
              className="absolute -top-0.5 h-3 w-0.5 rounded bg-foreground/60"
              style={{ left: `${expectedPercent}%` }}
              title={`Expected by now: ${fmt(item.expected)}`}
              aria-hidden="true"
            />
          ) : null}
        </div>
      </TableCell>
      <TableCell className="text-right tabular-nums">{item.status === 'not_started' ? '—' : fmt(item.expected)}</TableCell>
      <TableCell>
        <Badge variant={STATUS_VARIANT[item.status]}>{GOAL_STATUS_LABELS[item.status]}</Badge>
      </TableCell>
      {canManage ? (
        <TableCell className="text-right">
          <div className="flex justify-end gap-1">
            <Button variant="ghost" size="icon-sm" aria-label={`Change target for ${item.assignee.name}`} onClick={onEdit}>
              <Pencil className="size-4" aria-hidden="true" />
            </Button>
            <ConfirmDialog
              destructive
              title="Remove this goal?"
              description={`${item.assignee.name} — ${item.metricLabel}, ${item.periodLabel}.`}
              confirmLabel="Remove goal"
              trigger={
                <DialogTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove goal for ${item.assignee.name}`}>
                    <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                  </Button>
                </DialogTrigger>
              }
              onConfirm={onRemove}
            />
          </div>
        </TableCell>
      ) : null}
    </TableRow>
  );
}
