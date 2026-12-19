'use client';

import { AlertTriangle, ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { formatMetricValue, type DashboardFilters, type MetricCatalogueItem } from '@talentflow/types';

import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

import { ENTITY_LIST_PAGE, useMetricRecords } from './metrics-client';
import type { DrillRequest } from './widget-renderer';

const PAGE_SIZE = 25;

interface DrilldownSheetProps {
  request: DrillRequest | null;
  filters: DashboardFilters;
  catalogue: Map<string, MetricCatalogueItem>;
  onClose: () => void;
}

/**
 * The records behind a number. It reads the same fact query as the widget, so
 * the total here matches the figure that was clicked.
 */
export function DrilldownSheet({ request, filters, catalogue, onClose }: DrilldownSheetProps) {
  const [page, setPage] = useState(1);
  const [part, setPart] = useState<'numerator' | 'denominator'>('numerator');
  useEffect(() => {
    setPage(1);
    setPart(request?.part ?? 'numerator');
  }, [request]);

  const metric = request ? catalogue.get(request.metricId) : undefined;
  const isRatio = metric?.kind === 'ratio';
  const partMetric = isRatio ? catalogue.get((part === 'numerator' ? metric.numerator : metric.denominator) ?? '') : metric;

  const records = useMetricRecords(
    request
      ? {
          metricId: request.metricId,
          period: request.period ?? filters.period,
          scope: filters.scope,
          part: isRatio ? part : undefined,
          page,
          pageSize: PAGE_SIZE,
          dimension: request.dimension ? { groupBy: request.dimension.groupBy, key: request.dimension.key } : undefined,
        }
      : null,
  );

  const data = records.data;
  const unit = partMetric?.unit ?? metric?.unit ?? 'count';
  const listPage = metric ? ENTITY_LIST_PAGE[metric.entity] : undefined;
  const missingRate = data?.items.some((item) => item.missingRate) ?? false;

  return (
    <Sheet open={request !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent side="right" className="flex w-full flex-col gap-4 sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>{request?.title ?? 'Records'}</SheetTitle>
          <SheetDescription>
            {metric ? `${metric.description} ${metric.formula}.` : null}
            {data ? ` ${data.range.label}.` : null}
          </SheetDescription>
        </SheetHeader>

        {isRatio && metric ? (
          <Tabs value={part} onValueChange={(value) => { setPart(value as 'numerator' | 'denominator'); setPage(1); }}>
            <TabsList>
              <TabsTrigger value="numerator">{catalogue.get(metric.numerator ?? '')?.label ?? 'Numerator'}</TabsTrigger>
              <TabsTrigger value="denominator">{catalogue.get(metric.denominator ?? '')?.label ?? 'Denominator'}</TabsTrigger>
            </TabsList>
          </Tabs>
        ) : null}

        {data ? (
          <p className="text-sm">
            <span className="font-semibold tabular-nums">{data.meta.total}</span> record{data.meta.total === 1 ? '' : 's'}
            {unit !== 'count' ? (
              <>
                {' · '}
                <span className="font-semibold tabular-nums">
                  {formatMetricValue(unit === 'days' && data.meta.total ? data.totalValue / data.meta.total : data.totalValue, unit, data.currency)}
                </span>
                {unit === 'days' ? ' average' : ' total'}
              </>
            ) : null}
          </p>
        ) : null}

        {missingRate ? (
          <p className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
            Some amounts have no exchange rate for their month and are counted 1:1. Add rates under Settings → Currency.
          </p>
        ) : null}

        <div className="min-h-0 flex-1 overflow-auto">
          {records.isPending ? (
            <div className="space-y-2">
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-8 w-full" />
              ))}
            </div>
          ) : records.isError ? (
            <p className="text-sm text-muted-foreground">
              {records.error instanceof Error ? records.error.message : 'Could not load the records.'}
            </p>
          ) : data && data.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No records in this period.</p>
          ) : data ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Record</TableHead>
                  <TableHead className="hidden sm:table-cell">Who</TableHead>
                  <TableHead>When</TableHead>
                  {unit !== 'count' ? <TableHead className="text-right">Value</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((item) => (
                  <TableRow key={`${item.entityId}-${item.occurredAt}`}>
                    <TableCell className="max-w-64">
                      {item.href ? (
                        <Link href={item.href} className="block truncate text-sm font-medium hover:text-primary hover:underline">
                          {item.label}
                        </Link>
                      ) : (
                        <span className="block truncate text-sm font-medium">{item.label}</span>
                      )}
                      {item.sublabel || item.client ? (
                        <span className="block truncate text-2xs text-muted-foreground">
                          {[item.sublabel, item.client?.name].filter(Boolean).join(' · ')}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden text-xs sm:table-cell">{item.user?.fullName ?? '—'}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs">
                      {new Date(item.occurredAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
                    </TableCell>
                    {unit !== 'count' ? (
                      <TableCell className="whitespace-nowrap text-right text-xs tabular-nums">
                        {formatMetricValue(item.value, unit, data.currency)}
                        {item.originalCurrency && item.originalCurrency !== data.currency && item.originalAmount !== null ? (
                          <span className="block text-2xs text-muted-foreground">
                            {formatMetricValue(item.originalAmount, 'money', item.originalCurrency)}
                            {item.missingRate ? ' · no rate' : ''}
                          </span>
                        ) : null}
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
          {listPage ? (
            <Button asChild variant="outline" size="sm">
              <Link href={listPage.href}>
                Open {listPage.label}
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </Button>
          ) : (
            <span />
          )}
          {data && data.meta.totalPages > 1 ? (
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>
                Previous
              </Button>
              <span className="text-xs text-muted-foreground">
                {page} / {data.meta.totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= data.meta.totalPages}
                onClick={() => setPage((value) => value + 1)}
              >
                Next
              </Button>
            </div>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
