'use client';

import { Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import {
  GRANULARITIES,
  METRIC_DIMENSION_LABELS,
  METRIC_GROUPS,
  PERIOD_LABELS,
  WIDGET_METRIC_LIMITS,
  WIDGET_TYPES,
  WIDGET_TYPE_LABELS,
  widgetSchema,
  type MetricCatalogueItem,
  type MetricDimension,
  type PeriodKey,
  type Widget,
  type WidgetType,
} from '@talentflow/types';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const INHERIT = '__inherit__';
const NONE = '__none__';

const DEFAULT_SIZE: Record<WidgetType, { w: number; h: number }> = {
  kpi: { w: 3, h: 2 },
  trend: { w: 6, h: 4 },
  bar: { w: 6, h: 4 },
  funnel: { w: 4, h: 4 },
  leaderboard: { w: 4, h: 5 },
  donut: { w: 4, h: 4 },
  table: { w: 6, h: 4 },
  list: { w: 6, h: 4 },
};

const NEEDS_GROUP_BY = new Set<WidgetType>(['leaderboard', 'donut', 'table']);
const SHARED_UNIT = new Set<WidgetType>(['trend', 'bar', 'funnel']);

interface WidgetEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `null` adds a new widget below the existing ones. */
  widget: Widget | null;
  nextY: number;
  catalogue: MetricCatalogueItem[];
  onSave: (widget: Widget) => void;
}

function newId(): string {
  return `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Add or change one widget: its type, metrics, breakdown and period. */
export function WidgetEditorDialog({ open, onOpenChange, widget, nextY, catalogue, onSave }: WidgetEditorDialogProps) {
  const [type, setType] = useState<WidgetType>('kpi');
  const [title, setTitle] = useState('');
  const [metrics, setMetrics] = useState<string[]>([]);
  const [groupBy, setGroupBy] = useState<string>(NONE);
  const [granularity, setGranularity] = useState<string>(INHERIT);
  const [period, setPeriod] = useState<string>(INHERIT);
  const [limit, setLimit] = useState('');
  const [term, setTerm] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setType(widget?.type ?? 'kpi');
    setTitle(widget?.title ?? '');
    setMetrics(widget?.metrics ?? []);
    setGroupBy(widget?.groupBy ?? NONE);
    setGranularity(widget?.granularity ?? INHERIT);
    setPeriod(widget?.period ?? INHERIT);
    setLimit(widget?.limit ? String(widget.limit) : '');
    setTerm('');
    setError(null);
  }, [open, widget]);

  const byId = useMemo(() => new Map(catalogue.map((metric) => [metric.id, metric])), [catalogue]);
  const limits = WIDGET_METRIC_LIMITS[type];
  const firstUnit = metrics[0] ? byId.get(metrics[0])?.unit : undefined;

  // Breakdowns every chosen metric supports.
  const dimensions = useMemo(() => {
    const chosen = metrics.map((id) => byId.get(id)).filter(Boolean) as MetricCatalogueItem[];
    if (chosen.length === 0) return [] as MetricDimension[];
    return chosen.reduce<MetricDimension[]>(
      (common, metric) => common.filter((dimension) => metric.dimensions.includes(dimension)),
      [...chosen[0]!.dimensions],
    );
  }, [metrics, byId]);

  const visible = catalogue.filter((metric) => {
    const needle = term.trim().toLowerCase();
    return !needle || metric.label.toLowerCase().includes(needle) || metric.id.includes(needle);
  });

  function toggle(metric: MetricCatalogueItem) {
    setError(null);
    setMetrics((current) => {
      if (current.includes(metric.id)) return current.filter((id) => id !== metric.id);
      if (limits.max === 1) return [metric.id];
      if (current.length >= limits.max) return current;
      return [...current, metric.id];
    });
    if (!title) setTitle(metric.label);
  }

  function save() {
    const size = DEFAULT_SIZE[type];
    const candidate = {
      id: widget?.id ?? newId(),
      type,
      title: title.trim(),
      metrics,
      ...(groupBy !== NONE ? { groupBy } : {}),
      ...(granularity !== INHERIT && (type === 'trend' || type === 'bar') ? { granularity } : {}),
      ...(period !== INHERIT ? { period } : {}),
      ...(limit ? { limit: Number(limit) } : {}),
      ...(widget?.listSource ? { listSource: widget.listSource } : {}),
      layout: widget?.layout ?? { x: 0, y: nextY, w: size.w, h: size.h },
    };
    const parsed = widgetSchema.safeParse(candidate);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the widget settings.');
      return;
    }
    if (SHARED_UNIT.has(type) && new Set(metrics.map((id) => byId.get(id)?.unit)).size > 1) {
      setError('Metrics on one chart must share a unit. Put money and counts on separate widgets.');
      return;
    }
    onSave(parsed.data);
    onOpenChange(false);
  }

  const isMyDay = widget?.listSource === 'my_day';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{widget ? 'Edit widget' : 'Add a widget'}</DialogTitle>
          <DialogDescription>Every widget reads the metrics layer, so its numbers match reports and goals.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="widget-type">Type</Label>
              <Select
                value={type}
                disabled={isMyDay}
                onValueChange={(value) => {
                  const next = value as WidgetType;
                  setType(next);
                  setMetrics((current) => current.slice(0, WIDGET_METRIC_LIMITS[next].max));
                  if (!NEEDS_GROUP_BY.has(next) && next !== 'bar') setGroupBy(NONE);
                  setError(null);
                }}
              >
                <SelectTrigger id="widget-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WIDGET_TYPES.map((option) => (
                    <SelectItem key={option} value={option}>
                      {WIDGET_TYPE_LABELS[option]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="widget-title">Title</Label>
              <Input id="widget-title" value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} />
            </div>
          </div>

          {!isMyDay ? (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">
                Metrics{' '}
                <span className="text-xs font-normal text-muted-foreground">
                  ({limits.min === limits.max ? limits.max : `${Math.max(1, limits.min)}–${limits.max}`}
                  {SHARED_UNIT.has(type) ? ', same unit' : ''})
                </span>
              </legend>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  value={term}
                  onChange={(event) => setTerm(event.target.value)}
                  placeholder="Search metrics"
                  aria-label="Search metrics"
                  className="pl-9"
                />
              </div>
              <div className="max-h-56 space-y-3 overflow-auto rounded-md border border-border p-2">
                {METRIC_GROUPS.map((group) => {
                  const items = visible.filter((metric) => metric.group === group);
                  if (items.length === 0) return null;
                  return (
                    <div key={group}>
                      <p className="mb-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">{group}</p>
                      <ul className="grid gap-1 sm:grid-cols-2">
                        {items.map((metric) => {
                          const checked = metrics.includes(metric.id);
                          const blocked =
                            !metric.available ||
                            (!checked && SHARED_UNIT.has(type) && firstUnit !== undefined && metric.unit !== firstUnit);
                          const id = `metric-${metric.id}`;
                          return (
                            <li key={metric.id} className="flex items-start gap-2">
                              <Checkbox
                                id={id}
                                checked={checked}
                                disabled={blocked && !checked}
                                onCheckedChange={() => toggle(metric)}
                              />
                              <Label htmlFor={id} className="cursor-pointer text-xs font-normal leading-tight" title={metric.formula}>
                                {metric.label}
                                {!metric.available ? <span className="text-muted-foreground"> · revenue access</span> : null}
                              </Label>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </fieldset>
          ) : null}

          {!isMyDay ? (
            <div className="grid gap-4 sm:grid-cols-4">
              <div className="space-y-1.5 sm:col-span-1">
                <Label htmlFor="widget-group">Break down by</Label>
                <Select value={groupBy} onValueChange={setGroupBy} disabled={type === 'kpi' || type === 'trend' || type === 'funnel'}>
                  <SelectTrigger id="widget-group">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {!NEEDS_GROUP_BY.has(type) ? <SelectItem value={NONE}>{type === 'bar' ? 'Time' : 'Nothing'}</SelectItem> : null}
                    {dimensions.map((dimension) => (
                      <SelectItem key={dimension} value={dimension}>
                        {METRIC_DIMENSION_LABELS[dimension]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="widget-granularity">Interval</Label>
                <Select
                  value={granularity}
                  onValueChange={setGranularity}
                  disabled={!(type === 'trend' || (type === 'bar' && groupBy === NONE))}
                >
                  <SelectTrigger id="widget-granularity">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={INHERIT}>Automatic</SelectItem>
                    {GRANULARITIES.map((option) => (
                      <SelectItem key={option} value={option}>
                        {option.charAt(0).toUpperCase() + option.slice(1)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="widget-period">Period</Label>
                <Select value={period} onValueChange={setPeriod}>
                  <SelectTrigger id="widget-period">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={INHERIT}>Dashboard period</SelectItem>
                    {(Object.keys(PERIOD_LABELS) as PeriodKey[])
                      .filter((key) => key !== 'custom')
                      .map((key) => (
                        <SelectItem key={key} value={key}>
                          {PERIOD_LABELS[key]}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="widget-limit">Rows</Label>
                <Input
                  id="widget-limit"
                  type="number"
                  min={1}
                  max={50}
                  inputMode="numeric"
                  placeholder="Default"
                  value={limit}
                  onChange={(event) => setLimit(event.target.value)}
                />
              </div>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save}>{widget ? 'Update widget' : 'Add widget'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
