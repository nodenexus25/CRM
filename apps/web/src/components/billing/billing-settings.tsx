'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CreditCard, Minus } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import {
  FEATURE_KEYS,
  FEATURES,
  LIMITS,
  type BillingCurrency,
  type BillingIntervalKey,
  type BillingSummary,
  type PlanCatalogResponse,
} from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';
import { useEntitlements } from '@/lib/use-entitlements';
import { useSession } from '@/providers/session-provider';

import { CancelDialog, ChangePlanDialog, CheckoutDialog } from './billing-dialogs';
import { AddOnsCard, BillingDetailsCard, InvoicesCard } from './billing-panels';
import { formatDate, formatLimit, formatMoney } from './format';
import { UsageMeters } from './usage-meters';

const STATUS_LABELS: Record<string, { label: string; variant: 'success' | 'info' | 'warning' | 'destructive' | 'muted' }> = {
  TRIALING: { label: 'Free trial', variant: 'info' },
  ACTIVE: { label: 'Active', variant: 'success' },
  PAST_DUE: { label: 'Payment overdue', variant: 'warning' },
  UNPAID: { label: 'Unpaid', variant: 'destructive' },
  PAUSED: { label: 'Paused', variant: 'muted' },
  CANCELED: { label: 'Cancelled', variant: 'muted' },
};

/** Settings → Plan & billing: current plan, usage against limits and the plan comparison. */
export function BillingSettings({ actions }: { actions?: React.ReactNode } = {}) {
  const { has } = useSession();
  const { data: view, isPending } = useEntitlements();
  const [currency, setCurrency] = useState<BillingCurrency>('USD');
  const [interval, setInterval] = useState<BillingIntervalKey>('month');
  const canManage = has('billing:manage');
  const canRead = has('billing:read') || canManage;
  const queryClient = useQueryClient();
  const router = useRouter();
  const search = useSearchParams();

  const summary = useQuery({
    queryKey: queryKeys.billing.summary(),
    queryFn: () => api.get<BillingSummary>('/billing'),
    enabled: canRead,
    // Right after checkout the provider's webhook may still be on its way.
    refetchInterval: (query) => (search.get('checkout') === 'success' && query.state.data?.status === 'TRIALING' ? 2_000 : false),
  });

  useEffect(() => {
    const checkout = search.get('checkout') ?? search.get('addon');
    if (!checkout) return;
    if (checkout === 'success') toast.success('Payment received. Thank you!');
    if (checkout === 'cancelled') toast.info('Checkout cancelled. Nothing was charged.');
    void queryClient.invalidateQueries({ queryKey: queryKeys.entitlements.all });
    void queryClient.invalidateQueries({ queryKey: queryKeys.billing.all });
    const timer = setTimeout(() => router.replace('/settings/billing'), 10_000);
    return () => clearTimeout(timer);
  }, [search, queryClient, router]);

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.billing.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.entitlements.all }),
    ]);
  const reactivate = useMutation({
    mutationFn: () => api.post<BillingSummary>('/billing/reactivate', {}),
    onSuccess: async () => {
      await invalidate();
      toast.success('Welcome back: your subscription will renew as usual.');
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Could not reactivate'),
  });
  const keepPlan = useMutation({
    mutationFn: () => api.delete<BillingSummary>('/billing/change'),
    onSuccess: async () => {
      await invalidate();
      toast.success('Scheduled change dropped');
    },
  });
  const portal = useMutation({
    mutationFn: () => api.post<{ url: string | null }>('/billing/portal', {}),
    onSuccess: ({ url }) => (url ? window.location.assign(url) : toast.info('Your payment method is updated on the next payment page.')),
  });

  const plans = useQuery({
    queryKey: queryKeys.entitlements.plans(),
    queryFn: () => api.get<PlanCatalogResponse>('/plans'),
    staleTime: 10 * 60_000,
  });

  if (!canRead) {
    return (
      <>
        <PageHeader title="Plan & billing" />
        <EmptyState icon={CreditCard} title="You can’t see billing" description="Ask a workspace admin for access." />
      </>
    );
  }

  const status = view ? (STATUS_LABELS[view.status] ?? { label: view.status, variant: 'muted' as const }) : null;
  const sub = summary.data;
  const paid = Boolean(sub && sub.provider && sub.provider !== 'manual' && ['ACTIVE', 'PAST_DUE'].includes(sub.status ?? ''));
  // Invoice-billed (manual) workspaces are active without a provider; they change plan through us.
  const invoiced = Boolean(sub && !paid && sub.status === 'ACTIVE');
  const needsCheckout = Boolean(sub && !paid && !invoiced && view?.managed);
  const usedSeats = view?.limits.seats.usage ?? 1;

  return (
    <div className="space-y-6">
      <PageHeader title="Plan & billing" description="Your plan, what you’re using, and what each plan includes." actions={actions} />

      <Card data-testid="current-plan">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2">
              {isPending ? <Skeleton className="h-6 w-32" /> : view?.managed ? `${view.planName} plan` : 'Internal workspace'}
              {status && view?.managed ? <Badge variant={status.variant}>{status.label}</Badge> : null}
              {sub?.cancelAtPeriodEnd ? <Badge variant="warning">Cancels {formatDate(sub.currentPeriodEnd)}</Badge> : null}
            </CardTitle>
            <CardDescription>
              {view?.managed
                ? view.status === 'TRIALING'
                  ? `Trial ends ${formatDate(view.trialEndsAt)}.`
                  : view.currentPeriodEnd
                    ? `Current period ends ${formatDate(view.currentPeriodEnd)}.`
                    : 'Billed manually.'
                : 'No subscription: every feature is on and nothing is limited.'}
              {sub && paid && sub.amountMinor !== null
                ? ` ${sub.seats} seat${sub.seats === 1 ? '' : 's'}, ${formatMoney(sub.amountMinor, sub.currency)} per ${sub.interval === 'year' ? 'year' : 'month'}${sub.currency === 'INR' ? ' + GST' : ''}.`
                : ''}
            </CardDescription>
          </div>
          {sub && canManage && view?.managed ? (
            <div className="flex flex-wrap gap-2" data-testid="billing-actions">
              {needsCheckout ? (
                <CheckoutDialog summary={sub} usedSeats={usedSeats} trigger={<Button>Choose a plan</Button>} />
              ) : null}
              {sub.status !== 'CANCELED' && !invoiced ? (
                <ChangePlanDialog summary={sub} trigger={<Button variant={needsCheckout ? 'outline' : 'default'}>{needsCheckout ? 'Switch trial plan' : 'Change plan'}</Button>} />
              ) : null}
              {paid && sub.hasPortal ? (
                <Button variant="outline" onClick={() => portal.mutate()} disabled={portal.isPending}>
                  Update payment method
                </Button>
              ) : null}
              {sub.cancelAtPeriodEnd ||
              (sub.status === 'CANCELED' && sub.trialEndsAt && Date.parse(sub.trialEndsAt) > Date.now()) ? (
                <Button variant="outline" onClick={() => reactivate.mutate()} disabled={reactivate.isPending}>
                  Reactivate
                </Button>
              ) : sub.status !== 'CANCELED' && !invoiced ? (
                <CancelDialog summary={sub} trigger={<Button variant="ghost">Cancel subscription</Button>} />
              ) : null}
            </div>
          ) : null}
        </CardHeader>
        {sub?.pending ? (
          <CardContent>
            <p className="flex flex-wrap items-center gap-2 text-sm" role="status" data-testid="pending-change">
              Scheduled for {formatDate(sub.pending.at)}: {sub.pending.planCode ?? sub.planCode} plan
              {sub.pending.seats ? `, ${sub.pending.seats} seats` : ''}.
              {canManage ? (
                <Button variant="link" size="sm" className="h-auto p-0" onClick={() => keepPlan.mutate()}>
                  Keep current plan
                </Button>
              ) : null}
            </p>
          </CardContent>
        ) : null}
        {sub?.pastDueSince ? (
          <CardContent>
            <p className="text-sm text-destructive" role="alert">
              Your last payment failed on {formatDate(sub.pastDueSince)}. We’ll retry automatically; update your payment method to avoid interruption.
            </p>
          </CardContent>
        ) : null}
        {view?.accessReason ? (
          <CardContent>
            <p className="text-sm text-warning" role="status">
              {view.accessReason}
            </p>
          </CardContent>
        ) : null}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Usage</CardTitle>
          <CardDescription>Admins are emailed at 80 % and 100 % of each limit. Reads and exports are never blocked.</CardDescription>
        </CardHeader>
        <CardContent>{view ? <UsageMeters view={view} /> : <Skeleton className="h-40 w-full" />}</CardContent>
      </Card>

      {sub && view?.managed ? <AddOnsCard summary={sub} canManage={canManage} /> : null}

      {view?.managed ? <BillingDetailsCard details={sub?.details ?? null} canManage={canManage} /> : null}

      {view?.managed ? <InvoicesCard /> : null}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Compare plans</CardTitle>
            <CardDescription>Annual billing is two months free. Prices exclude GST where it applies.</CardDescription>
          </div>
          <div className="flex gap-2">
            <Tabs value={interval} onValueChange={(value) => setInterval(value as BillingIntervalKey)}>
              <TabsList>
                <TabsTrigger value="month">Monthly</TabsTrigger>
                <TabsTrigger value="year">Annual</TabsTrigger>
              </TabsList>
            </Tabs>
            <Tabs value={currency} onValueChange={(value) => setCurrency(value as BillingCurrency)}>
              <TabsList>
                <TabsTrigger value="USD">USD</TabsTrigger>
                <TabsTrigger value="INR">INR</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {plans.data ? (
            <table className="w-full min-w-[640px] text-sm" data-testid="plan-comparison">
              <thead>
                <tr className="border-b text-left">
                  <th className="py-2 pr-4 font-medium text-muted-foreground"> </th>
                  {plans.data.plans.map((plan) => {
                    const price = plan.prices.find((entry) => entry.currency === currency && entry.interval === interval);
                    return (
                      <th key={plan.code} className="py-2 pr-4 align-top">
                        <div className="flex items-center gap-2 font-semibold">
                          {plan.name}
                          {view?.managed && view.planCode === plan.code ? <Badge variant="default">Current</Badge> : null}
                        </div>
                        {price ? (
                          <div className="font-normal text-muted-foreground">
                            <span className="text-base font-semibold text-foreground">{formatMoney(price.baseMinor, currency)}</span>
                            /{interval === 'month' ? 'mo' : 'yr'} incl. {price.includedSeats} seats, then {formatMoney(price.seatMinor, currency)}/seat
                          </div>
                        ) : null}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {(['seats', 'activeJobs', 'candidates', 'storageGb', 'aiParsesPerMonth', 'emailsPerDay', 'scheduledReports', 'customDashboards'] as const).map((key) => (
                  <tr key={key} className="border-b last:border-0">
                    <td className="py-2 pr-4 text-muted-foreground">{LIMITS[key].label}</td>
                    {plans.data.plans.map((plan) => (
                      <td key={plan.code} className="py-2 pr-4 tabular-nums">
                        {formatLimit(plan.limits[key])}
                      </td>
                    ))}
                  </tr>
                ))}
                {FEATURE_KEYS.filter((key) => !FEATURES[key].phase).map((key) => (
                  <tr key={key} className="border-b last:border-0">
                    <td className="py-2 pr-4 text-muted-foreground">{FEATURES[key].label}</td>
                    {plans.data.plans.map((plan) => (
                      <td key={plan.code} className="py-2 pr-4">
                        {plan.features[key] ? (
                          <Check className="size-4 text-success" aria-label="Included" />
                        ) : (
                          <Minus className="size-4 text-muted-foreground" aria-label="Not included" />
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Skeleton className="h-64 w-full" />
          )}
          <p className="mt-3 text-xs text-muted-foreground">Enterprise: custom limits, SSO and priority support. Contact sales.</p>
        </CardContent>
      </Card>
    </div>
  );
}
