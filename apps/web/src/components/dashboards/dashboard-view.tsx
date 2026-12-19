'use client';

import 'react-grid-layout/css/styles.css';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  GripVertical,
  Home,
  LayoutGrid,
  MonitorPlay,
  MoreHorizontal,
  Pencil,
  Plus,
  Share2,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { GridLayout, useContainerWidth, type Layout } from 'react-grid-layout';
import { toast } from 'sonner';

import {
  GRID_COLUMNS,
  PERIOD_LABELS,
  type ComparisonKey,
  type DashboardDetail,
  type DashboardFilters,
  type DashboardSummary,
  type MetricScope,
  type PeriodKey,
  type Widget,
} from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

import { DrilldownSheet } from './drilldown-sheet';
import { useMetricCatalogue } from './metrics-client';
import { ShareDialog } from './share-dialog';
import { WidgetEditorDialog } from './widget-editor-dialog';
import { WidgetRenderer, type DrillRequest } from './widget-renderer';

export const ROW_HEIGHT = 72;
const GAP = 16;

export const COMPARISON_LABELS: Record<ComparisonKey, string> = {
  none: 'No comparison',
  previous_period: 'vs previous period',
  same_period_last_year: 'vs same period last year',
};

export const SCOPE_LABELS: Record<MetricScope, string> = { own: 'Me', team: 'My teams', tenant: 'Company' };

export const PERIOD_OPTIONS = (Object.keys(PERIOD_LABELS) as PeriodKey[]).filter((key) => key !== 'custom');

function dashboardHref(id: string): string {
  return `/dashboard?d=${encodeURIComponent(id)}`;
}

/** The scopes the caller may pick, widest first. */
export function useAllowedScopes(): MetricScope[] {
  const { has } = useSession();
  const scopes: MetricScope[] = [];
  if (has('report:view_all')) scopes.push('tenant');
  if (has('report:view_all') || has('report:view_team')) scopes.push('team');
  scopes.push('own');
  return scopes;
}

/** Clamps a dashboard's preferred scope to what the viewer holds. */
export function effectiveFilters(filters: DashboardFilters, allowed: MetricScope[]): DashboardFilters {
  const scope = filters.scope && allowed.includes(filters.scope) ? filters.scope : allowed[0];
  return { ...filters, scope };
}

/**
 * Static grid: a 12-column CSS grid on wide screens, one column (in reading
 * order) on narrow ones.
 */
export function StaticGrid({ widgets, render }: { widgets: Widget[]; render: (widget: Widget) => React.ReactNode }) {
  const ordered = [...widgets].sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
  return (
    <div
      className="grid grid-cols-1 gap-4 lg:grid-cols-12"
      style={{ gridAutoRows: `minmax(${ROW_HEIGHT}px, auto)` }}
    >
      {ordered.map((widget) => (
        <div
          key={widget.id}
          className="min-h-0 lg:[grid-column:var(--col)] lg:[grid-row:var(--row)]"
          style={
            {
              '--col': `${widget.layout.x + 1} / span ${widget.layout.w}`,
              '--row': `${widget.layout.y + 1} / span ${widget.layout.h}`,
              minHeight: widget.layout.h * ROW_HEIGHT + (widget.layout.h - 1) * GAP,
            } as React.CSSProperties
          }
        >
          {render(widget)}
        </div>
      ))}
    </div>
  );
}

function EditableGrid({
  widgets,
  onChange,
  render,
  onEdit,
  onRemove,
}: {
  widgets: Widget[];
  onChange: (widgets: Widget[]) => void;
  render: (widget: Widget) => React.ReactNode;
  onEdit: (widget: Widget) => void;
  onRemove: (widget: Widget) => void;
}) {
  const { width, containerRef, mounted } = useContainerWidth();
  const layout: Layout = widgets.map((widget) => ({ i: widget.id, ...widget.layout, minW: 2, minH: 2 }));

  function apply(next: Layout) {
    const byId = new Map(next.map((item) => [item.i, item]));
    const changed = widgets.some((widget) => {
      const item = byId.get(widget.id);
      return (
        item !== undefined &&
        (item.x !== widget.layout.x || item.y !== widget.layout.y || item.w !== widget.layout.w || item.h !== widget.layout.h)
      );
    });
    if (!changed) return;
    onChange(
      widgets.map((widget) => {
        const item = byId.get(widget.id);
        return item
          ? { ...widget, layout: { x: item.x, y: item.y, w: Math.min(item.w, GRID_COLUMNS - item.x), h: Math.min(item.h, 12) } }
          : widget;
      }),
    );
  }

  return (
    <div ref={containerRef} className="rounded-lg border border-dashed border-border p-1">
      {mounted ? (
        <GridLayout
          width={width}
          layout={layout}
          gridConfig={{ cols: GRID_COLUMNS, rowHeight: ROW_HEIGHT, margin: [GAP, GAP], containerPadding: [8, 8] }}
          dragConfig={{ handle: '.widget-drag-handle' }}
          onLayoutChange={apply}
        >
          {widgets.map((widget) => (
            <div key={widget.id} className="group relative">
              <div className="pointer-events-none h-full opacity-90">{render(widget)}</div>
              <div className="absolute right-2 top-2 flex items-center gap-1 rounded-md border border-border bg-background/95 p-0.5 shadow-sm">
                <button
                  type="button"
                  className="widget-drag-handle cursor-move rounded p-1 text-muted-foreground hover:text-foreground"
                  aria-label={`Move ${widget.title}`}
                >
                  <GripVertical className="size-4" aria-hidden="true" />
                </button>
                <Button variant="ghost" size="icon-sm" aria-label={`Edit ${widget.title}`} onClick={() => onEdit(widget)}>
                  <Pencil className="size-4" aria-hidden="true" />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Remove ${widget.title}`} onClick={() => onRemove(widget)}>
                  <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                </Button>
              </div>
            </div>
          ))}
        </GridLayout>
      ) : (
        <Skeleton className="h-64 w-full" />
      )}
    </div>
  );
}

/**
 * A dashboard page: the switcher, shared filters, the widget grid, edit mode
 * for custom dashboards and the drill-down drawer. `dashboardId` null shows
 * the caller's home dashboard.
 */
export function DashboardView({ dashboardId }: { dashboardId: string | null }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { has } = useSession();
  const allowedScopes = useAllowedScopes();
  const canManage = has('dashboard:manage');

  const catalogue = useMetricCatalogue();
  const catalogueMap = useMemo(() => new Map((catalogue.data ?? []).map((metric) => [metric.id, metric])), [catalogue.data]);

  const list = useQuery({
    queryKey: queryKeys.dashboards.list,
    queryFn: () => api.get<DashboardSummary[]>('/dashboards'),
    staleTime: 60_000,
  });
  const dashboard = useQuery({
    queryKey: dashboardId ? queryKeys.dashboards.detail(dashboardId) : queryKeys.dashboards.home,
    queryFn: () =>
      api.get<DashboardDetail>(dashboardId ? `/dashboards/${encodeURIComponent(dashboardId)}` : '/dashboards/home'),
    staleTime: 60_000,
  });

  const [filters, setFilters] = useState<DashboardFilters | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Widget[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingWidget, setEditingWidget] = useState<Widget | null>(null);
  const [drill, setDrill] = useState<DrillRequest | null>(null);
  const [share, setShare] = useState<'share' | 'defaults' | null>(null);
  const [naming, setNaming] = useState<'create' | 'duplicate' | 'rename' | null>(null);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);

  const detail = dashboard.data;
  useEffect(() => {
    if (!detail) return;
    setFilters(effectiveFilters(detail.filters, allowedScopes));
    setEditing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when a different dashboard loads
  }, [detail?.id, detail?.updatedAt]);

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: queryKeys.dashboards.all });

  const save = useMutation({
    mutationFn: (body: { widgets?: Widget[]; name?: string; filters?: DashboardFilters }) =>
      api.patch<DashboardDetail>(`/dashboards/${encodeURIComponent(detail!.id)}`, body),
    onSuccess: () => {
      invalidate();
      setEditing(false);
      toast.success('Dashboard saved');
    },
    onError: (failure: unknown) => toast.error(describeApiError(failure)),
  });

  const create = useMutation({
    mutationFn: (input: { name: string; duplicateOf?: string }) =>
      input.duplicateOf
        ? api.post<DashboardDetail>(`/dashboards/${encodeURIComponent(input.duplicateOf)}/duplicate`, { name: input.name })
        : api.post<DashboardDetail>('/dashboards', { name: input.name, filters: filters ?? undefined }),
    onSuccess: (created, input) => {
      invalidate();
      setNaming(null);
      toast.success(input.duplicateOf ? 'Dashboard duplicated' : 'Dashboard created');
      router.push(dashboardHref(created.id));
    },
    onError: (failure: unknown) => setNameError(describeApiError(failure)),
  });

  const remove = useMutation({
    mutationFn: () => api.delete<{ deleted: true }>(`/dashboards/${encodeURIComponent(detail!.id)}`),
    onSuccess: () => {
      invalidate();
      toast.success('Dashboard deleted');
      router.push('/dashboard');
    },
    onError: (failure: unknown) => toast.error(describeApiError(failure)),
  });

  if (dashboard.isError) {
    return (
      <div className="mx-auto w-full max-w-7xl space-y-6">
        <PageHeader title="Dashboard" />
        <div className="rounded-lg border border-border p-6 text-sm">
          <p>{describeApiError(dashboard.error, 'This dashboard could not be loaded.')}</p>
          <Button asChild variant="outline" size="sm" className="mt-3">
            <Link href="/dashboard">Go to my dashboard</Link>
          </Button>
        </div>
      </div>
    );
  }

  const widgets = editing ? draft : (detail?.widgets ?? []);
  const nextY = widgets.reduce((max, widget) => Math.max(max, widget.layout.y + widget.layout.h), 0);
  const systemItems = (list.data ?? []).filter((item) => item.system);
  const customItems = (list.data ?? []).filter((item) => !item.system);

  const render = (widget: Widget) =>
    filters ? (
      <WidgetRenderer widget={widget} filters={filters} catalogue={catalogueMap} onDrill={setDrill} editing={editing} />
    ) : (
      <Skeleton className="h-full w-full" />
    );

  function openNaming(mode: 'create' | 'duplicate' | 'rename') {
    setNaming(mode);
    setNameError(null);
    setName(mode === 'create' ? '' : mode === 'duplicate' ? `${detail?.name ?? 'Dashboard'} (copy)` : (detail?.name ?? ''));
  }

  function submitName() {
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError('Give the dashboard a name.');
      return;
    }
    if (naming === 'rename') {
      save.mutate({ name: trimmed }, { onSuccess: () => setNaming(null) });
    } else {
      create.mutate({ name: trimmed, duplicateOf: naming === 'duplicate' ? detail?.id : undefined });
    }
  }

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5">
      <PageHeader
        title="Dashboard"
        description={detail ? (detail.description ?? detail.name) : undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Select value={detail?.id ?? ''} onValueChange={(value) => router.push(dashboardHref(value))}>
              <SelectTrigger className="w-56" aria-label="Choose a dashboard">
                <SelectValue placeholder="Dashboard" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectLabel>Standard</SelectLabel>
                  {systemItems.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
                {customItems.length > 0 ? (
                  <SelectGroup>
                    <SelectLabel>Custom</SelectLabel>
                    {customItems.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ) : null}
              </SelectContent>
            </Select>
            {editing ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEditingWidget(null);
                    setEditorOpen(true);
                  }}
                >
                  <Plus className="size-4" aria-hidden="true" />
                  Add widget
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setEditing(false)} disabled={save.isPending}>
                  Cancel
                </Button>
                <Button size="sm" loading={save.isPending} onClick={() => save.mutate({ widgets: draft, filters: filters ?? undefined })}>
                  Save layout
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" size="sm" onClick={() => openNaming('create')}>
                  <Plus className="size-4" aria-hidden="true" />
                  New
                </Button>
                {detail ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="icon-sm" aria-label="Dashboard actions">
                        <MoreHorizontal className="size-4" aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {detail.canEdit ? (
                        <>
                          <DropdownMenuItem
                            onSelect={() => {
                              setDraft(detail.widgets);
                              setEditing(true);
                            }}
                          >
                            <LayoutGrid className="size-4" aria-hidden="true" />
                            Edit layout
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => openNaming('rename')}>
                            <Pencil className="size-4" aria-hidden="true" />
                            Rename
                          </DropdownMenuItem>
                        </>
                      ) : null}
                      <DropdownMenuItem onSelect={() => openNaming('duplicate')}>
                        <Copy className="size-4" aria-hidden="true" />
                        Duplicate
                      </DropdownMenuItem>
                      {canManage && !detail.system ? (
                        <DropdownMenuItem onSelect={() => setShare('share')}>
                          <Share2 className="size-4" aria-hidden="true" />
                          Share…
                        </DropdownMenuItem>
                      ) : null}
                      {canManage ? (
                        <DropdownMenuItem onSelect={() => setShare('defaults')}>
                          <Home className="size-4" aria-hidden="true" />
                          Set as home for roles…
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem asChild>
                        <Link href={`/tv?d=${encodeURIComponent(detail.id)}`} target="_blank" rel="noopener">
                          <MonitorPlay className="size-4" aria-hidden="true" />
                          TV mode
                        </Link>
                      </DropdownMenuItem>
                      {detail.canEdit ? (
                        <>
                          <DropdownMenuSeparator />
                          <ConfirmDialog
                            destructive
                            title={`Delete “${detail.name}”?`}
                            description="Anyone it was shared with loses it, and roles that landed on it go back to their standard dashboard."
                            confirmLabel="Delete dashboard"
                            trigger={
                              <DialogTrigger asChild>
                                <DropdownMenuItem onSelect={(event) => event.preventDefault()} className="text-destructive">
                                  <Trash2 className="size-4" aria-hidden="true" />
                                  Delete
                                </DropdownMenuItem>
                              </DialogTrigger>
                            }
                            onConfirm={() => remove.mutateAsync().then(() => undefined)}
                          />
                        </>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </>
            )}
          </div>
        }
      />

      {filters ? (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Dashboard filters">
          <Select value={filters.period} onValueChange={(value) => setFilters({ ...filters, period: value as DashboardFilters['period'] })}>
            <SelectTrigger className="w-44" aria-label="Period">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PERIOD_OPTIONS.map((key) => (
                <SelectItem key={key} value={key}>
                  {PERIOD_LABELS[key]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={filters.compare} onValueChange={(value) => setFilters({ ...filters, compare: value as ComparisonKey })}>
            <SelectTrigger className="w-52" aria-label="Comparison">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(COMPARISON_LABELS) as ComparisonKey[]).map((key) => (
                <SelectItem key={key} value={key}>
                  {COMPARISON_LABELS[key]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {allowedScopes.length > 1 ? (
            <Select value={filters.scope} onValueChange={(value) => setFilters({ ...filters, scope: value as MetricScope })}>
              <SelectTrigger className="w-36" aria-label="Whose numbers">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {allowedScopes.map((scope) => (
                  <SelectItem key={scope} value={scope}>
                    {SCOPE_LABELS[scope]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {detail && !detail.system && detail.canEdit && !editing ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => save.mutate({ filters })}
              disabled={save.isPending}
              title="Make these filters the dashboard's starting point"
            >
              Save as default filters
            </Button>
          ) : null}
        </div>
      ) : null}

      {dashboard.isPending || !detail ? (
        <div className="grid gap-4 lg:grid-cols-4">
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-36 w-full" />
          ))}
        </div>
      ) : widgets.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-10 text-center">
          <p className="text-sm font-medium">This dashboard has no widgets yet.</p>
          {detail.canEdit ? (
            <Button
              className="mt-3"
              size="sm"
              onClick={() => {
                if (!editing) {
                  setDraft([]);
                  setEditing(true);
                }
                setEditingWidget(null);
                setEditorOpen(true);
              }}
            >
              Add a widget
            </Button>
          ) : null}
        </div>
      ) : editing ? (
        <EditableGrid
          widgets={draft}
          onChange={setDraft}
          render={render}
          onEdit={(widget) => {
            setEditingWidget(widget);
            setEditorOpen(true);
          }}
          onRemove={(widget) => setDraft((current) => current.filter((item) => item.id !== widget.id))}
        />
      ) : (
        <StaticGrid widgets={widgets} render={render} />
      )}

      <WidgetEditorDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        widget={editingWidget}
        nextY={nextY}
        catalogue={catalogue.data ?? []}
        onSave={(widget) =>
          setDraft((current) =>
            current.some((item) => item.id === widget.id)
              ? current.map((item) => (item.id === widget.id ? widget : item))
              : [...current, widget],
          )
        }
      />

      {filters ? (
        <DrilldownSheet request={drill} filters={filters} catalogue={catalogueMap} onClose={() => setDrill(null)} />
      ) : null}

      {detail && share ? (
        <ShareDialog dashboard={detail} mode={share} open onOpenChange={(open) => (open ? undefined : setShare(null))} />
      ) : null}

      <Dialog open={naming !== null} onOpenChange={(open) => (open ? undefined : setNaming(null))}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {naming === 'create' ? 'New dashboard' : naming === 'duplicate' ? 'Duplicate dashboard' : 'Rename dashboard'}
            </DialogTitle>
            <DialogDescription>
              {naming === 'rename' ? 'The new name is shown to everyone it is shared with.' : 'New dashboards are private until you share them.'}
            </DialogDescription>
          </DialogHeader>
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submitName();
            }}
            className="space-y-2"
          >
            <Label htmlFor="dashboard-name">Name</Label>
            <Input
              id="dashboard-name"
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={Boolean(nameError)}
              aria-describedby={nameError ? 'dashboard-name-error' : undefined}
            />
            {nameError ? (
              <p id="dashboard-name-error" role="alert" className="text-xs text-destructive">
                {nameError}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setNaming(null)}>
                Cancel
              </Button>
              <Button type="submit" loading={create.isPending || save.isPending}>
                {naming === 'rename' ? 'Rename' : 'Create'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
