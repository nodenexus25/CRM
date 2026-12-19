'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Coins, ShieldOff, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import type { ExchangeRateItem, UpsertExchangeRateRequest } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DialogTrigger } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'AUD', 'CAD', 'SGD', 'AED', 'ZAR', 'NZD', 'JPY', 'CHF'] as const;

interface RateList {
  reportingCurrency: string;
  items: ExchangeRateItem[];
}

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(key: string): string {
  const [year, month] = key.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Monthly exchange rates into the reporting currency. Revenue metrics convert
 * each placement or deal at the rate of the month it was booked in; a month
 * without a rate counts 1:1 and is flagged in the drill-down.
 */
export default function CurrencySettingsPage() {
  const { has } = useSession();
  const queryClient = useQueryClient();
  const canManage = has('exchange_rate:manage');
  const canRead = canManage || has('report:revenue');

  const [month, setMonth] = useState(currentMonth);
  const [fromCurrency, setFromCurrency] = useState('EUR');
  const [rate, setRate] = useState('');
  const [error, setError] = useState<string | null>(null);

  const rates = useQuery({
    queryKey: queryKeys.exchangeRates.list({}),
    queryFn: () => api.get<RateList>('/exchange-rates'),
    enabled: canRead,
  });

  const reporting = rates.data?.reportingCurrency ?? 'USD';

  const save = useMutation({
    mutationFn: (body: UpsertExchangeRateRequest) => api.put<ExchangeRateItem>('/exchange-rates', body),
    onSuccess: (item) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.exchangeRates.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.metrics.all });
      toast.success(`Saved ${item.fromCurrency} → ${item.toCurrency} for ${monthLabel(item.month)}`);
      setRate('');
      setError(null);
    },
    onError: (failure: unknown) => setError(describeApiError(failure)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.delete<{ deleted: true }>(`/exchange-rates/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.exchangeRates.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.metrics.all });
      toast.success('Rate removed');
    },
    onError: (failure: unknown) => toast.error(describeApiError(failure)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = Number(rate);
    if (!/^\d{4}-\d{2}$/.test(month)) {
      setError('Pick a month.');
      return;
    }
    if (!Number.isFinite(value) || value <= 0) {
      setError('Enter a rate above zero.');
      return;
    }
    save.mutate({ month, fromCurrency, rate: value });
  }

  if (!canRead) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <PageHeader title="Currency" description="Exchange rates used by revenue reporting." />
        <EmptyState
          icon={ShieldOff}
          title="You do not have access to exchange rates"
          description="Ask a workspace administrator for revenue reporting access."
        />
      </div>
    );
  }

  const items = rates.data?.items ?? [];
  const sourceOptions = CURRENCIES.filter((code) => code !== reporting);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <PageHeader
        title="Currency"
        description={`Revenue is reported in ${reporting}. Set a monthly rate for every other currency you bill in.`}
      />

      {canManage ? (
        <Card>
          <CardHeader>
            <CardTitle>Add or update a rate</CardTitle>
            <CardDescription>
              One rate per currency per month. Saving an existing month replaces it and recalculates
              that month&apos;s revenue.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form noValidate onSubmit={submit} className="grid items-end gap-3 sm:grid-cols-[10rem_8rem_1fr_auto]">
              <div className="space-y-1.5">
                <Label htmlFor="fx-month">Month</Label>
                <Input id="fx-month" type="month" value={month} onChange={(event) => setMonth(event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="fx-from">From</Label>
                <Select value={fromCurrency} onValueChange={setFromCurrency}>
                  <SelectTrigger id="fx-from">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sourceOptions.map((code) => (
                      <SelectItem key={code} value={code}>
                        {code}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="fx-rate">
                  1 {fromCurrency} = ? {reporting}
                </Label>
                <Input
                  id="fx-rate"
                  type="number"
                  min={0}
                  step="0.000001"
                  inputMode="decimal"
                  value={rate}
                  onChange={(event) => setRate(event.target.value)}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'fx-error' : undefined}
                />
              </div>
              <Button type="submit" loading={save.isPending}>
                Save rate
              </Button>
            </form>
            {error ? (
              <p id="fx-error" role="alert" className="mt-2 text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Rates</CardTitle>
          <CardDescription>Most recent month first.</CardDescription>
        </CardHeader>
        <CardContent>
          {rates.isPending ? (
            <div className="space-y-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              icon={Coins}
              title="No exchange rates yet"
              description={`Amounts in other currencies are counted 1:1 against ${reporting} until a rate is set.`}
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Month</TableHead>
                  <TableHead>Pair</TableHead>
                  <TableHead className="text-right">Rate</TableHead>
                  {canManage ? (
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  ) : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>{monthLabel(item.month)}</TableCell>
                    <TableCell>
                      {item.fromCurrency} → {item.toCurrency}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{item.rate}</TableCell>
                    {canManage ? (
                      <TableCell className="text-right">
                        <ConfirmDialog
                          destructive
                          title="Remove this rate?"
                          description={`${monthLabel(item.month)} amounts in ${item.fromCurrency} will count 1:1 until a new rate is set.`}
                          confirmLabel="Remove rate"
                          trigger={
                            <DialogTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`Remove ${item.fromCurrency} rate for ${monthLabel(item.month)}`}
                              >
                                <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                              </Button>
                            </DialogTrigger>
                          }
                          onConfirm={() => remove.mutateAsync(item.id).then(() => undefined)}
                        />
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
