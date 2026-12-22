'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Copy, Download, Play, Plus, Save, Trash2, X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import {
  BUILDER_AGGREGATE_LABELS,
  BUILDER_AGGREGATES,
  BUILDER_OPERATOR_LABELS,
  BUILDER_TYPE_OPERATORS,
  GRANULARITIES,
  PERIOD_KEYS,
  PERIOD_LABELS,
  UNSAVED_REPORT_SCHEDULE_MESSAGE,
  formatMetricValue,
  type BuilderAggregate,
  type BuilderCatalogueEntity,
  type BuilderDefinitionInput,
  type BuilderEntity,
  type BuilderField,
  type BuilderFilter,
  type BuilderOperator,
  type BuilderResult,
  type Granularity,
  type SavedReportItem,
} from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DialogTrigger } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { api, apiDownload } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

import { useBackgroundExport } from './background-export';
import { ScheduleDialog } from './schedule-dialog';

interface Draft {
  entity: BuilderEntity;
  columns: string[];
  filters: BuilderFilter[];
  grouped: boolean;
  groupField: string;
  granularity: Granularity;
  measures: { fn: BuilderAggregate; field?: string }[];
  limit: number;
}

function emptyDraft(entity: BuilderEntity = 'placements', fields: BuilderField[] = []): Draft {
  return {
    entity,
    columns: fields.slice(0, 4).map((field) => field.key),
    filters: [],
    grouped: false,
    groupField: fields.find((field) => field.groupable)?.key ?? '',
    granularity: 'month',
    measures: [{ fn: 'count' }],
    limit: 200,
  };
}

/** `fields` is the entity's catalogue: only date fields are bucketed (the API rejects a granularity elsewhere). */
function toDefinition(draft: Draft, fields: readonly BuilderField[]): BuilderDefinitionInput {
  const isDate = fields.find((field) => field.key === draft.groupField)?.type === 'date';
  return draft.grouped
    ? {
        entity: draft.entity,
        columns: [],
        filters: draft.filters,
        groupBy: { field: draft.groupField, granularity: isDate ? draft.granularity : undefined },
        measures: draft.measures,
        limit: draft.limit,
      }
    : { entity: draft.entity, columns: draft.columns, filters: draft.filters, groupBy: null, measures: [], limit: draft.limit };
}

function fromDefinition(definition: SavedReportItem['definition']): Draft {
  return {
    entity: definition.entity,
    columns: definition.columns,
    filters: definition.filters,
    grouped: Boolean(definition.groupBy),
    groupField: definition.groupBy?.field ?? '',
    granularity: definition.groupBy?.granularity ?? 'month',
    measures: definition.measures.length ? definition.measures : [{ fn: 'count' }],
    limit: definition.limit,
  };
}

/**
 * The custom report builder: pick an entity, columns or a grouping with
 * measures, and filters; run it; save, share, duplicate and export. Every
 * field comes from the server's whitelisted catalogue, already trimmed to what
 * the caller may see.
 */
export function ReportBuilder() {
  const { has } = useSession();
  const canBuild = has('report:build');
  const canExport = has('report:export');
  const canSchedule = has('report:schedule');
  const router = useRouter();
  const searchParams = useSearchParams();
  const savedId = searchParams.get('id');
  const queryClient = useQueryClient();

  const catalogue = useQuery({
    queryKey: queryKeys.builder.catalogue,
    queryFn: () => api.get<BuilderCatalogueEntity[]>('/report-builder/catalogue'),
    staleTime: 10 * 60_000,
  });
  const saved = useQuery({
    queryKey: queryKeys.savedReports.detail(savedId ?? ''),
    queryFn: () => api.get<SavedReportItem>(`/saved-reports/${savedId}`),
    enabled: Boolean(savedId),
  });

  const [draft, setDraft] = useState<Draft | null>(null);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [result, setResult] = useState<BuilderResult | null>(null);

  const entities = useMemo(() => (catalogue.data ?? []).filter((entity) => entity.available), [catalogue.data]);
  const entity = entities.find((candidate) => candidate.key === draft?.entity);
  const fields = entity?.fields ?? [];
  const isOwner = saved.data ? saved.data.isOwner : true;
  const editable = canBuild && isOwner;

  // Initialise from the saved report, or a sensible empty draft.
  useEffect(() => {
    if (draft || !catalogue.data) return;
    if (savedId) {
      if (!saved.data) return;
      setDraft(fromDefinition(saved.data.definition));
      setName(saved.data.name);
      setShared(saved.data.visibility === 'workspace');
      return;
    }
    const first = entities[0];
    if (first) setDraft(emptyDraft(first.key, first.fields));
  }, [catalogue.data, draft, entities, saved.data, savedId]);

  const runDraft = useMutation({
    mutationFn: () =>
      canBuild
        ? api.post<BuilderResult>('/report-builder/run', { definition: toDefinition(draft!, fields) })
        : api.get<BuilderResult>(`/saved-reports/${savedId}/run`),
    onSuccess: setResult,
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not run this report')),
  });

  // Run a saved report as soon as it is loaded.
  useEffect(() => {
    if (savedId && draft && !result && !runDraft.isPending && !runDraft.isError) runDraft.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedId, draft]);

  const save = useMutation({
    mutationFn: async () => {
      const body = { name: name.trim(), definition: toDefinition(draft!, fields), visibility: shared ? 'workspace' : 'private' };
      return savedId && isOwner
        ? api.patch<SavedReportItem>(`/saved-reports/${savedId}`, body)
        : api.post<SavedReportItem>('/saved-reports', body);
    },
    onSuccess: (item) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.savedReports.all });
      toast.success(savedId ? 'Report saved' : 'Report created');
      if (item.id !== savedId) router.replace(`/reports/builder?id=${item.id}`);
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not save this report')),
  });

  const duplicate = useMutation({
    mutationFn: () => api.post<SavedReportItem>(`/saved-reports/${savedId}/duplicate`),
    onSuccess: (item) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.savedReports.all });
      toast.success('Copied into a private report you own');
      setDraft(null);
      setResult(null);
      router.replace(`/reports/builder?id=${item.id}`);
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not duplicate')),
  });

  const remove = useMutation({
    mutationFn: () => api.delete<{ deleted: true }>(`/saved-reports/${savedId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.savedReports.all });
      toast.success('Report deleted');
      router.replace('/reports');
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not delete')),
  });

  const background = useBackgroundExport();
  const [scheduling, setScheduling] = useState(false);

  const download = useMutation({
    mutationFn: (format: 'csv' | 'xlsx' | 'pdf') =>
      savedId && !canBuild
        ? apiDownload(`/saved-reports/${savedId}/export`, { query: { format } })
        : apiDownload('/report-builder/export', {
            query: { format, name: name.trim() || 'Custom report', definition: JSON.stringify(toDefinition(draft!, fields)) },
          }),
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not export')),
  });

  if (!canBuild && !savedId) {
    return <EmptyState title="Building reports is not part of your role" description="Ask a workspace admin for report-builder access." />;
  }
  if (catalogue.isPending || !draft || (savedId && saved.isPending)) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (saved.isError) return <EmptyState title="Report not found" description={describeApiError(saved.error)} />;

  const update = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setResult(null);
  };
  const groupable = fields.filter((field) => field.groupable);
  const groupField = fields.find((field) => field.key === draft.groupField);
  const aggregatable = (fn: BuilderAggregate) =>
    fields.filter((field) =>
      fn === 'sum' || fn === 'avg'
        ? field.type === 'number' || field.type === 'money'
        : fn === 'min' || fn === 'max'
          ? ['number', 'money', 'date'].includes(field.type)
          : true,
    );

  return (
    <div className="space-y-5">
      <PageHeader
        title={saved.data?.name ?? 'New custom report'}
        description={saved.data && !isOwner ? `Shared by ${saved.data.owner?.name ?? 'a former user'}. You see it in your own reporting scope.` : 'Pick what to count or list. Numbers respect your reporting scope.'}
        breadcrumbs={[{ label: 'Reports', href: '/reports' }, { label: saved.data?.name ?? 'Builder' }]}
        actions={
          <div className="flex flex-wrap gap-2">
            {canExport ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" disabled={download.isPending}>
                    <Download className="size-4" aria-hidden="true" />
                    {download.isPending ? 'Preparing…' : 'Export'}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => download.mutate('csv')}>CSV</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => download.mutate('xlsx')}>Excel (.xlsx)</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => download.mutate('pdf')}>PDF</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">In the background (up to 50,000 rows)</DropdownMenuLabel>
                  {(['csv', 'xlsx', 'pdf'] as const).map((format) => (
                    <DropdownMenuItem
                      key={format}
                      disabled={background.isPending}
                      onSelect={() =>
                        background.mutate(
                          savedId && !canBuild
                            ? { source: 'saved', savedReportId: savedId, format }
                            : { source: 'builder', definition: toDefinition(draft!, fields), name: name.trim() || 'Custom report', format },
                        )
                      }
                    >
                      {format === 'csv' ? 'CSV' : format === 'xlsx' ? 'Excel (.xlsx)' : 'PDF'}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {savedId && canSchedule ? (
              <Button variant="outline" onClick={() => setScheduling(true)}>
                <CalendarClock className="size-4" aria-hidden="true" />
                Schedule
              </Button>
            ) : null}
            {!savedId && canSchedule && canBuild ? (
              // Not `disabled`: a disabled button swallows hover and focus, so the
              // reason would never show. It stays focusable and explains itself.
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    aria-disabled="true"
                    className="cursor-not-allowed opacity-60"
                    onClick={() => toast.info(UNSAVED_REPORT_SCHEDULE_MESSAGE)}
                  >
                    <CalendarClock className="size-4" aria-hidden="true" />
                    Schedule
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Save the report first to schedule it.</TooltipContent>
              </Tooltip>
            ) : null}
            {savedId && canBuild ? (
              <Button variant="outline" onClick={() => duplicate.mutate()} loading={duplicate.isPending}>
                <Copy className="size-4" aria-hidden="true" />
                Duplicate
              </Button>
            ) : null}
            {savedId && isOwner && canBuild ? (
              <ConfirmDialog
                destructive
                title="Delete this report?"
                description="People it is shared with lose it too."
                confirmLabel="Delete report"
                trigger={
                  <DialogTrigger asChild>
                    <Button variant="outline">
                      <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                      Delete
                    </Button>
                  </DialogTrigger>
                }
                onConfirm={() => remove.mutateAsync().then(() => undefined)}
              />
            ) : null}
          </div>
        }
      />

      <div className="grid gap-5 xl:grid-cols-[22rem_1fr]">
        <Card className="h-fit">
          <CardHeader>
            <CardTitle className="text-base">Definition</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <fieldset disabled={!editable} className="space-y-4 disabled:opacity-70">
              <div className="space-y-1.5">
                <Label htmlFor="builder-entity">Report on</Label>
                <Select
                  value={draft.entity}
                  onValueChange={(value) => {
                    const next = entities.find((candidate) => candidate.key === value);
                    if (next) update(emptyDraft(next.key, next.fields));
                  }}
                >
                  <SelectTrigger id="builder-entity">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {entities.map((candidate) => (
                      <SelectItem key={candidate.key} value={candidate.key}>
                        {candidate.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {entity ? <p className="text-xs text-muted-foreground">{entity.description}</p> : null}
              </div>

              <div className="flex items-center gap-2">
                <Switch id="builder-grouped" checked={draft.grouped} onCheckedChange={(grouped) => update({ grouped })} />
                <Label htmlFor="builder-grouped" className="text-sm font-normal">
                  Group rows and count or total them
                </Label>
              </div>

              {draft.grouped ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-[1fr_7rem] gap-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="builder-group">Group by</Label>
                      <Select value={draft.groupField} onValueChange={(groupFieldKey) => update({ groupField: groupFieldKey })}>
                        <SelectTrigger id="builder-group">
                          <SelectValue placeholder="Pick a field" />
                        </SelectTrigger>
                        <SelectContent>
                          {groupable.map((field) => (
                            <SelectItem key={field.key} value={field.key}>
                              {field.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {groupField?.type === 'date' ? (
                      <div className="space-y-1.5">
                        <Label htmlFor="builder-granularity">By</Label>
                        <Select value={draft.granularity} onValueChange={(value) => update({ granularity: value as Granularity })}>
                          <SelectTrigger id="builder-granularity">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {GRANULARITIES.map((granularity) => (
                              <SelectItem key={granularity} value={granularity}>
                                {granularity}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                  </div>
                  <div className="space-y-2">
                    <Label>Measures</Label>
                    {draft.measures.map((measure, index) => (
                      <div key={index} className="flex items-center gap-2">
                        <Select
                          value={measure.fn}
                          onValueChange={(fn) => {
                            const measures = [...draft.measures];
                            measures[index] = { fn: fn as BuilderAggregate, field: fn === 'count' ? undefined : aggregatable(fn as BuilderAggregate)[0]?.key };
                            update({ measures });
                          }}
                        >
                          <SelectTrigger className="w-36" aria-label={`Measure ${index + 1}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {BUILDER_AGGREGATES.map((fn) => (
                              <SelectItem key={fn} value={fn} disabled={fn !== 'count' && aggregatable(fn).length === 0}>
                                {BUILDER_AGGREGATE_LABELS[fn]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {measure.fn !== 'count' ? (
                          <Select
                            value={measure.field ?? ''}
                            onValueChange={(field) => {
                              const measures = [...draft.measures];
                              measures[index] = { ...measure, field };
                              update({ measures });
                            }}
                          >
                            <SelectTrigger className="flex-1" aria-label={`Field for measure ${index + 1}`}>
                              <SelectValue placeholder="Field" />
                            </SelectTrigger>
                            <SelectContent>
                              {aggregatable(measure.fn).map((field) => (
                                <SelectItem key={field.key} value={field.key}>
                                  {field.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <span className="flex-1 text-xs text-muted-foreground">rows</span>
                        )}
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remove measure ${index + 1}`}
                          disabled={draft.measures.length === 1}
                          onClick={() => update({ measures: draft.measures.filter((_, other) => other !== index) })}
                        >
                          <X className="size-4" aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                    <Button variant="ghost" size="sm" disabled={draft.measures.length >= 10} onClick={() => update({ measures: [...draft.measures, { fn: 'count' }] })}>
                      <Plus className="size-4" aria-hidden="true" />
                      Add measure
                    </Button>
                  </div>
                </div>
              ) : (
                <fieldset className="space-y-1.5">
                  <legend className="text-sm font-medium">Columns</legend>
                  <div className="grid max-h-56 grid-cols-2 gap-1 overflow-y-auto rounded-md border p-2">
                    {fields.map((field) => {
                      const checked = draft.columns.includes(field.key);
                      return (
                        <label key={field.key} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(value) =>
                              update({ columns: value ? [...draft.columns, field.key] : draft.columns.filter((key) => key !== field.key) })
                            }
                          />
                          {field.label}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              )}

              <div className="space-y-2">
                <Label>Filters</Label>
                {draft.filters.map((filter, index) => (
                  <FilterRow
                    key={index}
                    index={index}
                    filter={filter}
                    fields={fields}
                    onChange={(next) => {
                      const filters = [...draft.filters];
                      filters[index] = next;
                      update({ filters });
                    }}
                    onRemove={() => update({ filters: draft.filters.filter((_, other) => other !== index) })}
                  />
                ))}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={draft.filters.length >= 20 || fields.length === 0}
                  onClick={() => {
                    const field = fields.find((candidate) => candidate.type === 'date') ?? fields[0]!;
                    update({ filters: [...draft.filters, defaultFilter(field)] });
                  }}
                >
                  <Plus className="size-4" aria-hidden="true" />
                  Add filter
                </Button>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="builder-limit">Rows on screen</Label>
                <Input
                  id="builder-limit"
                  type="number"
                  min={1}
                  max={1000}
                  value={draft.limit}
                  onChange={(event) => update({ limit: Math.max(1, Math.min(1000, Number(event.target.value) || 1)) })}
                />
              </div>
            </fieldset>

            <Button className="w-full" onClick={() => runDraft.mutate()} loading={runDraft.isPending}>
              <Play className="size-4" aria-hidden="true" />
              Run report
            </Button>

            {editable ? (
              <div className="space-y-2 border-t pt-4">
                <Label htmlFor="builder-name">Name</Label>
                <Input id="builder-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder="e.g. Placements by client" />
                <div className="flex items-center gap-2">
                  <Switch id="builder-shared" checked={shared} onCheckedChange={setShared} />
                  <Label htmlFor="builder-shared" className="text-sm font-normal">
                    Share with the workspace
                  </Label>
                </div>
                <Button variant="outline" className="w-full" disabled={!name.trim()} loading={save.isPending} onClick={() => save.mutate()}>
                  <Save className="size-4" aria-hidden="true" />
                  {savedId ? 'Save changes' : 'Save report'}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <ResultTable result={result} pending={runDraft.isPending} />
      </div>
      {scheduling && savedId ? (
        <ScheduleDialog
          source={{ source: 'saved', savedReportId: savedId }}
          defaultName={saved.data?.name}
          onClose={() => setScheduling(false)}
        />
      ) : null}
    </div>
  );
}

function defaultFilter(field: BuilderField): BuilderFilter {
  if (field.type === 'date') return { field: field.key, op: 'in_period', value: 'this_month' };
  if (field.type === 'boolean') return { field: field.key, op: 'eq', value: true };
  if (field.type === 'enum') return { field: field.key, op: 'eq', value: field.options?.[0]?.value ?? '' };
  if (field.type === 'number' || field.type === 'money') return { field: field.key, op: 'gte', value: 0 };
  return { field: field.key, op: 'contains', value: '' };
}

function FilterRow({
  index,
  filter,
  fields,
  onChange,
  onRemove,
}: {
  index: number;
  filter: BuilderFilter;
  fields: BuilderField[];
  onChange: (filter: BuilderFilter) => void;
  onRemove: () => void;
}) {
  const field = fields.find((candidate) => candidate.key === filter.field);
  const operators = field ? BUILDER_TYPE_OPERATORS[field.type] : [];
  const money = field?.type === 'money';
  const scalar = Array.isArray(filter.value) ? filter.value[0] : filter.value;

  const valueInput = () => {
    if (!field || filter.op === 'is_empty' || filter.op === 'not_empty') return null;
    if (filter.op === 'in_period') {
      return (
        <Select value={String(filter.value ?? 'this_month')} onValueChange={(value) => onChange({ ...filter, value })}>
          <SelectTrigger aria-label={`Filter ${index + 1} period`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIOD_KEYS.filter((key) => key !== 'custom').map((key) => (
              <SelectItem key={key} value={key}>
                {PERIOD_LABELS[key]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    if (field.type === 'boolean') {
      return (
        <Select value={String(filter.value)} onValueChange={(value) => onChange({ ...filter, value: value === 'true' })}>
          <SelectTrigger aria-label={`Filter ${index + 1} value`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="true">Yes</SelectItem>
            <SelectItem value="false">No</SelectItem>
          </SelectContent>
        </Select>
      );
    }
    if (field.type === 'enum' && (filter.op === 'eq' || filter.op === 'neq')) {
      return (
        <Select value={String(scalar ?? '')} onValueChange={(value) => onChange({ ...filter, value })}>
          <SelectTrigger aria-label={`Filter ${index + 1} value`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(field.options ?? []).map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    if (filter.op === 'between') {
      const [from, to] = Array.isArray(filter.value) ? filter.value : ['', ''];
      const type = field.type === 'date' ? 'date' : 'number';
      const parse = (raw: string) => (type === 'date' ? raw : money ? Math.round(Number(raw) * 100) : Number(raw));
      const show = (value: unknown) => (value === undefined || value === '' ? '' : type === 'date' ? String(value).slice(0, 10) : money ? Number(value) / 100 : String(value));
      return (
        <div className="grid grid-cols-2 gap-1">
          <Input type={type} aria-label={`Filter ${index + 1} from`} value={show(from) as string} onChange={(event) => onChange({ ...filter, value: [parse(event.target.value), to ?? ''] as never })} />
          <Input type={type} aria-label={`Filter ${index + 1} to`} value={show(to) as string} onChange={(event) => onChange({ ...filter, value: [from ?? '', parse(event.target.value)] as never })} />
        </div>
      );
    }
    if (filter.op === 'in' || filter.op === 'not_in') {
      const list = Array.isArray(filter.value) ? filter.value.join(', ') : '';
      return (
        <Input
          aria-label={`Filter ${index + 1} values`}
          placeholder={field.type === 'enum' ? (field.options ?? []).map((option) => option.value).slice(0, 3).join(', ') : 'a, b, c'}
          value={list}
          onChange={(event) => onChange({ ...filter, value: event.target.value.split(',').map((part) => part.trim()).filter(Boolean) })}
        />
      );
    }
    const type = field.type === 'date' ? 'date' : field.type === 'number' || field.type === 'money' ? 'number' : 'text';
    return (
      <Input
        type={type}
        aria-label={`Filter ${index + 1} value`}
        value={scalar === undefined ? '' : type === 'date' ? String(scalar).slice(0, 10) : money ? String(Number(scalar) / 100) : String(scalar)}
        onChange={(event) => {
          const raw = event.target.value;
          onChange({ ...filter, value: type === 'number' ? (money ? Math.round(Number(raw) * 100) : Number(raw)) : raw });
        }}
      />
    );
  };

  return (
    <div className="space-y-1 rounded-md border p-2">
      <div className="flex items-center gap-1">
        <Select
          value={filter.field}
          onValueChange={(key) => {
            const next = fields.find((candidate) => candidate.key === key);
            if (next) onChange(defaultFilter(next));
          }}
        >
          <SelectTrigger className="flex-1" aria-label={`Filter ${index + 1} field`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {fields.map((candidate) => (
              <SelectItem key={candidate.key} value={candidate.key}>
                {candidate.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={filter.op}
          onValueChange={(op) => {
            const next = op as BuilderOperator;
            const value =
              next === 'in' || next === 'not_in' ? [] : next === 'between' ? ['', ''] : next === 'in_period' ? 'this_month' : next === 'is_empty' || next === 'not_empty' ? undefined : filter.value;
            onChange({ ...filter, op: next, value: value as BuilderFilter['value'] });
          }}
        >
          <SelectTrigger className="w-32" aria-label={`Filter ${index + 1} operator`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {operators.map((op) => (
              <SelectItem key={op} value={op}>
                {BUILDER_OPERATOR_LABELS[op]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="ghost" size="icon-sm" aria-label={`Remove filter ${index + 1}`} onClick={onRemove}>
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
      {valueInput()}
    </div>
  );
}

function ResultTable({ result, pending }: { result: BuilderResult | null; pending: boolean }) {
  if (pending && !result) return <Skeleton className="h-80 w-full" />;
  if (!result) {
    return (
      <Card>
        <CardContent className="p-6">
          <EmptyState icon={Play} title="Run the report to see results" description="Up to 1,000 rows show here; exports go up to 50,000." />
        </CardContent>
      </Card>
    );
  }
  const show = (value: string | number | boolean | null, type: BuilderResult['columns'][number]['type']) => {
    if (value === null) return '—';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (type === 'money' && typeof value === 'number') return formatMetricValue(value, 'money');
    if (type === 'date' && typeof value === 'string') return value.slice(0, 10);
    if (typeof value === 'number') return value.toLocaleString();
    return value;
  };
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">
          {result.rows.length.toLocaleString()} row{result.rows.length === 1 ? '' : 's'}
        </CardTitle>
        <div className="flex items-center gap-2">
          {result.truncated ? <Badge variant="warning">More rows match — narrow the filters or export</Badge> : null}
          <Badge variant="muted">{result.scope === 'tenant' ? 'Whole workspace' : result.scope === 'team' ? 'My teams' : 'My records'}</Badge>
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto p-0">
        {result.rows.length === 0 ? (
          <div className="p-6">
            <EmptyState title="No rows match" description="Loosen the filters or pick a longer period." />
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {result.columns.map((column) => (
                  <TableHead key={column.key} className={column.type === 'number' || column.type === 'money' ? 'text-right' : undefined}>
                    {column.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.rows.map((row, rowIndex) => (
                <TableRow key={rowIndex}>
                  {row.map((cell, index) => {
                    const column = result.columns[index]!;
                    return (
                      <TableCell key={index} className={column.type === 'number' || column.type === 'money' ? 'text-right tabular-nums' : undefined}>
                        {show(cell, column.type)}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
