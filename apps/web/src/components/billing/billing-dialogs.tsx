'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import {
  CANCELLATION_REASON_LABELS,
  CANCELLATION_REASONS,
  type BillingCurrency,
  type BillingIntervalKey,
  type BillingSummary,
  type CancellationReason,
  type CheckoutResponse,
  type PlanCatalogResponse,
  type PlanChangePreview,
} from '@talentflow/types';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

import { formatDate, formatMoney } from './format';

type SelfServePlan = 'STARTER' | 'GROWTH' | 'PRO';

function usePlans() {
  return useQuery({
    queryKey: queryKeys.entitlements.plans(),
    queryFn: () => api.get<PlanCatalogResponse>('/plans'),
    staleTime: 10 * 60_000,
  });
}

function priceLine(plans: PlanCatalogResponse | undefined, code: string, currency: BillingCurrency, interval: BillingIntervalKey, seats: number) {
  const plan = plans?.plans.find((entry) => entry.code === code);
  const price = plan?.prices.find((entry) => entry.currency === currency && entry.interval === interval);
  if (!plan || !price) return null;
  const total = price.baseMinor + Math.max(0, seats - price.includedSeats) * price.seatMinor;
  return { plan, price, total };
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError || error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

function PlanFields({
  planCode,
  setPlanCode,
  interval,
  setInterval,
  seats,
  setSeats,
  plans,
}: {
  planCode: SelfServePlan;
  setPlanCode: (value: SelfServePlan) => void;
  interval: BillingIntervalKey;
  setInterval: (value: BillingIntervalKey) => void;
  seats: number;
  setSeats: (value: number) => void;
  plans: PlanCatalogResponse | undefined;
}) {
  const maxSeats = plans?.plans.find((plan) => plan.code === planCode)?.limits.seats ?? 1000;
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <div className="space-y-1.5">
        <Label htmlFor="billing-plan">Plan</Label>
        <Select value={planCode} onValueChange={(value) => setPlanCode(value as SelfServePlan)}>
          <SelectTrigger id="billing-plan">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(plans?.plans ?? []).map((plan) => (
              <SelectItem key={plan.code} value={plan.code}>
                {plan.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="billing-interval">Billing</Label>
        <Select value={interval} onValueChange={(value) => setInterval(value as BillingIntervalKey)}>
          <SelectTrigger id="billing-interval">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="month">Monthly</SelectItem>
            <SelectItem value="year">Annual (2 months free)</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="billing-seats">Seats</Label>
        <Input
          id="billing-seats"
          type="number"
          min={1}
          max={maxSeats}
          value={seats}
          onChange={(event) => setSeats(Math.max(1, Math.min(maxSeats, Number(event.target.value) || 1)))}
        />
      </div>
    </div>
  );
}

/** Choose a plan and pay on the provider's hosted page. */
export function CheckoutDialog({ summary, trigger, usedSeats }: { summary: BillingSummary; trigger: ReactNode; usedSeats: number }) {
  const [open, setOpen] = useState(false);
  const plans = usePlans();
  const [planCode, setPlanCode] = useState<SelfServePlan>(
    summary.planCode === 'STARTER' || summary.planCode === 'PRO' ? summary.planCode : 'GROWTH',
  );
  const [interval, setInterval] = useState<BillingIntervalKey>(summary.interval ?? 'month');
  const [seats, setSeats] = useState(Math.max(1, usedSeats, summary.seats));
  const [currency, setCurrency] = useState<BillingCurrency>(summary.currency);
  const [coupon, setCoupon] = useState('');

  const checkout = useMutation({
    mutationFn: () =>
      api.post<CheckoutResponse>('/billing/checkout', {
        planCode,
        interval,
        seats,
        currency,
        ...(coupon.trim() ? { coupon: coupon.trim() } : {}),
      }),
    onSuccess: (session) => {
      window.location.assign(session.url);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const line = priceLine(plans.data, planCode, currency, interval, seats);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-lg" data-testid="checkout-dialog">
        <DialogHeader>
          <DialogTitle>Choose a plan</DialogTitle>
          <DialogDescription>You’ll pay on our payment partner’s secure page. We never see your card or UPI details.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <PlanFields {...{ planCode, setPlanCode, interval, setInterval, seats, setSeats }} plans={plans.data} />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="billing-currency">Currency</Label>
              <Select value={currency} onValueChange={(value) => setCurrency(value as BillingCurrency)}>
                <SelectTrigger id="billing-currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="INR">INR (₹) — cards, UPI, netbanking</SelectItem>
                  <SelectItem value="USD">USD ($) — international cards</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-coupon">Discount code</Label>
              <Input id="billing-coupon" value={coupon} onChange={(event) => setCoupon(event.target.value.toUpperCase())} placeholder="Optional" />
            </div>
          </div>
          {line ? (
            <p className="rounded-md bg-muted px-3 py-2 text-sm" data-testid="checkout-total">
              <span className="font-semibold">{formatMoney(line.total, currency)}</span> per {interval === 'month' ? 'month' : 'year'} for{' '}
              {seats} seat{seats === 1 ? '' : 's'}
              {currency === 'INR' ? ', plus 18 % GST' : ''}.
            </p>
          ) : null}
          {seats < usedSeats ? (
            <p className="text-sm text-destructive">You have {usedSeats} users; choose at least {usedSeats} seats.</p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => checkout.mutate()} disabled={checkout.isPending || seats < usedSeats}>
            {checkout.isPending ? 'Opening checkout…' : 'Continue to payment'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Change plan, billing interval or seats on a paid subscription (or during the trial). */
export function ChangePlanDialog({ summary, trigger }: { summary: BillingSummary; trigger: ReactNode }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const plans = usePlans();
  const [planCode, setPlanCode] = useState<SelfServePlan>(
    (['STARTER', 'GROWTH', 'PRO'] as const).find((code) => code === summary.planCode) ?? 'GROWTH',
  );
  const [interval, setInterval] = useState<BillingIntervalKey>(summary.interval ?? 'month');
  const [seats, setSeats] = useState(Math.max(1, summary.seats));
  const [preview, setPreview] = useState<PlanChangePreview | null>(null);

  const body = { planCode, interval, seats };
  const previewMutation = useMutation({
    mutationFn: () => api.post<PlanChangePreview>('/billing/change/preview', body),
    onSuccess: setPreview,
    onError: () => setPreview(null),
  });
  useEffect(() => {
    if (!open) return;
    const handle = setTimeout(() => previewMutation.mutate(), 250);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, planCode, interval, seats]);

  const change = useMutation({
    mutationFn: () => api.post<BillingSummary>('/billing/change', body),
    onSuccess: async (next) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.billing.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.entitlements.all }),
      ]);
      toast.success(next.pending ? `Scheduled for ${formatDate(next.pending.at)}` : 'Plan updated');
      setOpen(false);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const blocked = preview?.kind === 'downgrade' && preview.overLimits.length > 0;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-lg" data-testid="change-plan-dialog">
        <DialogHeader>
          <DialogTitle>Change plan or seats</DialogTitle>
          <DialogDescription>Upgrades apply now and are prorated. Downgrades apply at the end of the billing period.</DialogDescription>
        </DialogHeader>
        <PlanFields {...{ planCode, setPlanCode, interval, setInterval, seats, setSeats }} plans={plans.data} />
        {preview ? (
          <div className="space-y-2 rounded-md bg-muted px-3 py-2 text-sm" data-testid="change-preview">
            {preview.kind === 'no_change' ? (
              <p>That’s your current plan.</p>
            ) : (
              <>
                <p>
                  {formatMoney(preview.currentAmountMinor, preview.currency)} → <span className="font-semibold">{formatMoney(preview.newAmountMinor, preview.currency)}</span> per{' '}
                  {interval === 'month' ? 'month' : 'year'}.
                </p>
                <p className="text-muted-foreground">
                  {preview.kind === 'upgrade'
                    ? preview.dueNowMinor > 0
                      ? `About ${formatMoney(preview.dueNowMinor, preview.currency)} is charged now for the rest of this period.`
                      : 'Takes effect now.'
                    : `Takes effect on ${formatDate(preview.effectiveAt)}.`}
                </p>
              </>
            )}
            {blocked ? (
              <ul className="list-disc pl-5 text-destructive">
                {preview.overLimits.map((item) => (
                  <li key={item.key}>
                    {item.label}: {item.usage.toLocaleString('en-US')} in use, the new plan allows {item.newLimit.toLocaleString('en-US')}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => change.mutate()} disabled={change.isPending || !preview || preview.kind === 'no_change' || blocked}>
            {preview?.kind === 'downgrade' ? 'Schedule change' : 'Confirm change'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Cancel at the end of the period, with the exit survey. */
export function CancelDialog({ summary, trigger }: { summary: BillingSummary; trigger: ReactNode }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<CancellationReason | ''>('');
  const [comment, setComment] = useState('');
  const cancel = useMutation({
    mutationFn: () => api.post<BillingSummary>('/billing/cancel', { reason, ...(comment.trim() ? { comment: comment.trim() } : {}) }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.billing.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.entitlements.all }),
      ]);
      toast.success('Subscription cancelled');
      setOpen(false);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const endsAt = summary.status === 'TRIALING' ? summary.trialEndsAt : summary.currentPeriodEnd;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-md" data-testid="cancel-dialog">
        <DialogHeader>
          <DialogTitle>Cancel your subscription?</DialogTitle>
          <DialogDescription>
            You keep full access until {formatDate(endsAt)}. After that the workspace becomes read-only; nothing is deleted and you can
            export everything or come back at any time.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="cancel-reason">What’s the main reason?</Label>
            <Select value={reason} onValueChange={(value) => setReason(value as CancellationReason)}>
              <SelectTrigger id="cancel-reason">
                <SelectValue placeholder="Choose a reason" />
              </SelectTrigger>
              <SelectContent>
                {CANCELLATION_REASONS.map((key) => (
                  <SelectItem key={key} value={key}>
                    {CANCELLATION_REASON_LABELS[key]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cancel-comment">Anything we could have done better? (optional)</Label>
            <Textarea id="cancel-comment" value={comment} onChange={(event) => setComment(event.target.value)} rows={3} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Keep subscription
          </Button>
          <Button variant="destructive" onClick={() => cancel.mutate()} disabled={!reason || cancel.isPending}>
            Cancel subscription
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
