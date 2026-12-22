'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileText, Package } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import {
  GST_STATE_CODES,
  LIMITS,
  type BillingDetailsView,
  type BillingSummary,
  type CheckoutResponse,
  type InvoiceItem,
  type LimitKey,
  type PlanCatalogResponse,
} from '@talentflow/types';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

import { formatDate, formatMoney } from './format';

const COUNTRIES = [
  ['IN', 'India'],
  ['US', 'United States'],
  ['GB', 'United Kingdom'],
  ['AE', 'United Arab Emirates'],
  ['SG', 'Singapore'],
  ['AU', 'Australia'],
  ['CA', 'Canada'],
  ['DE', 'Germany'],
] as const;

const TAX_LABELS: Record<InvoiceItem['taxType'], string> = {
  CGST_SGST: 'CGST + SGST',
  IGST: 'IGST',
  EXPORT_LUT: 'Export (LUT)',
  NONE: 'No GST',
};

const messageOf = (error: unknown) => (error instanceof ApiError || error instanceof Error ? error.message : 'Something went wrong.');

/** Who the tax invoice is addressed to: legal name, address, state (place of supply) and GSTIN. */
export function BillingDetailsCard({ details, canManage }: { details: BillingDetailsView | null; canManage: boolean }) {
  const queryClient = useQueryClient();
  const empty = {
    legalName: '',
    email: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    stateCode: '',
    postalCode: '',
    country: 'IN',
    gstin: '',
  };
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!details) return;
    setForm({
      legalName: details.legalName,
      email: details.email,
      addressLine1: details.addressLine1 ?? '',
      addressLine2: details.addressLine2 ?? '',
      city: details.city ?? '',
      stateCode: details.stateCode ?? '',
      postalCode: details.postalCode ?? '',
      country: details.country,
      gstin: details.gstin ?? '',
    });
  }, [details]);
  const set = (key: keyof typeof empty) => (value: string) => setForm((current) => ({ ...current, [key]: value }));

  const save = useMutation({
    mutationFn: () =>
      api.put<BillingDetailsView>('/billing/details', {
        ...form,
        stateCode: form.country === 'IN' ? form.stateCode || null : null,
        gstin: form.country === 'IN' ? form.gstin : '',
      }),
    onSuccess: async () => {
      setErrors({});
      await queryClient.invalidateQueries({ queryKey: queryKeys.billing.all });
      toast.success('Billing details saved');
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        setErrors(Object.fromEntries(error.issues.filter((issue) => issue.path).map((issue) => [issue.path as string, issue.message])));
      }
      toast.error(messageOf(error));
    },
  });

  const field = (key: keyof typeof empty, label: string, props: Record<string, unknown> = {}) => (
    <div className="space-y-1.5">
      <Label htmlFor={`billing-${key}`}>{label}</Label>
      <Input id={`billing-${key}`} value={form[key]} onChange={(event) => set(key)(event.target.value)} disabled={!canManage} {...props} />
      {errors[key] ? <p className="text-xs text-destructive">{errors[key]}</p> : null}
    </div>
  );

  return (
    <Card data-testid="billing-details">
      <CardHeader>
        <CardTitle>Billing details</CardTitle>
        <CardDescription>Printed on your tax invoices. Indian businesses: add your GSTIN to claim input tax credit.</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          {field('legalName', 'Legal name')}
          {field('email', 'Billing email', { type: 'email' })}
          {field('addressLine1', 'Address')}
          {field('addressLine2', 'Address line 2')}
          {field('city', 'City')}
          {field('postalCode', 'PIN / postal code')}
          <div className="space-y-1.5">
            <Label htmlFor="billing-country">Country</Label>
            <Select value={form.country} onValueChange={set('country')} disabled={!canManage}>
              <SelectTrigger id="billing-country">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COUNTRIES.map(([code, name]) => (
                  <SelectItem key={code} value={code}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {form.country === 'IN' ? (
            <div className="space-y-1.5">
              <Label htmlFor="billing-stateCode">State (place of supply)</Label>
              <Select value={form.stateCode} onValueChange={set('stateCode')} disabled={!canManage}>
                <SelectTrigger id="billing-stateCode">
                  <SelectValue placeholder="Choose a state" />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(GST_STATE_CODES)
                    .sort((a, b) => a[1].localeCompare(b[1]))
                    .map(([code, name]) => (
                      <SelectItem key={code} value={code}>
                        {name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              {errors.stateCode ? <p className="text-xs text-destructive">{errors.stateCode}</p> : null}
            </div>
          ) : null}
          {form.country === 'IN' ? field('gstin', 'GSTIN (optional)', { placeholder: '29ABCDE1234F1Z5', maxLength: 15 }) : null}
          {canManage ? (
            <div className="sm:col-span-2">
              <Button type="submit" disabled={save.isPending}>
                Save billing details
              </Button>
            </div>
          ) : null}
        </form>
      </CardContent>
    </Card>
  );
}

export function InvoicesCard() {
  const invoices = useQuery({ queryKey: queryKeys.billing.invoices(), queryFn: () => api.get<InvoiceItem[]>('/billing/invoices') });
  const download = useMutation({
    mutationFn: (id: string) => api.get<{ url: string; fileName: string }>(`/billing/invoices/${id}/pdf`),
    onSuccess: ({ url }) => window.open(url, '_blank', 'noopener'),
    onError: (error) => toast.error(messageOf(error)),
  });
  return (
    <Card data-testid="invoices">
      <CardHeader>
        <CardTitle>Invoices</CardTitle>
        <CardDescription>GST tax invoices for every payment.</CardDescription>
      </CardHeader>
      <CardContent>
        {invoices.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : (invoices.data ?? []).length === 0 ? (
          <EmptyState icon={FileText} title="No invoices yet" description="Your first invoice appears here after your first payment." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Number</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Tax</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {(invoices.data ?? []).map((invoice) => (
                <TableRow key={invoice.id}>
                  <TableCell className="font-medium tabular-nums">{invoice.number}</TableCell>
                  <TableCell>{formatDate(invoice.issuedAt)}</TableCell>
                  <TableCell>
                    <Badge variant="muted">{TAX_LABELS[invoice.taxType]}</Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(invoice.totalMinor, invoice.currency)}</TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => download.mutate(invoice.id)}
                      disabled={download.isPending}
                      aria-label={`Download invoice ${invoice.number}`}
                    >
                      <Download className="size-4" aria-hidden="true" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/** Top-ups for metered limits, bought on the provider's hosted page. */
export function AddOnsCard({ summary, canManage }: { summary: BillingSummary; canManage: boolean }) {
  const catalog = useQuery({
    queryKey: queryKeys.entitlements.plans(),
    queryFn: () => api.get<PlanCatalogResponse>('/plans'),
    staleTime: 10 * 60_000,
  });
  const buy = useMutation({
    mutationFn: (packCode: string) => api.post<CheckoutResponse>('/billing/add-ons', { packCode, quantity: 1 }),
    onSuccess: (session) => window.location.assign(session.url),
    onError: (error) => toast.error(messageOf(error)),
  });
  const packs = catalog.data?.addOns ?? [];
  const active = summary.addOns.filter((addOn) => addOn.status === 'active');
  return (
    <Card data-testid="add-ons">
      <CardHeader>
        <CardTitle>Add-ons</CardTitle>
        <CardDescription>Need a little more of one thing? Top it up without changing plan.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {active.length > 0 ? (
          <ul className="space-y-1 text-sm">
            {active.map((addOn) => (
              <li key={addOn.id} className="flex items-center gap-2">
                <Package className="size-4 text-muted-foreground" aria-hidden="true" />
                {addOn.name}
                <span className="text-muted-foreground">{addOn.endsAt ? `until ${formatDate(addOn.endsAt)}` : 'renews with your plan'}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-3">
          {packs.map((pack) => {
            const price = pack.prices.find((entry) => entry.currency === summary.currency);
            return (
              <div key={pack.code} className="rounded-lg border p-3 text-sm">
                <div className="font-medium">{pack.name}</div>
                <div className="text-muted-foreground">
                  {LIMITS[pack.limitKey as LimitKey]?.label} · {pack.term === 'month' ? 'this billing month' : 'monthly'}
                </div>
                <div className="mt-2 flex items-center justify-between">
                  <span className="font-semibold">{price ? formatMoney(price.amountMinor, summary.currency) : '—'}</span>
                  {canManage ? (
                    <Button size="sm" variant="outline" onClick={() => buy.mutate(pack.code)} disabled={buy.isPending || !price}>
                      Buy
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
