'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { CreditCard, FlaskConical } from 'lucide-react';
import { useSearchParams } from 'next/navigation';

import type { FakeCheckoutResult, FakeCheckoutSession } from '@talentflow/types';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { formatMoney } from './format';

/**
 * Plays the payment provider's hosted checkout when the fake provider is on
 * (local development and tests). Paying or declining sends the same signed
 * webhooks a real provider would.
 */
export function FakeCheckout() {
  const sessionId = useSearchParams().get('session') ?? '';
  const session = useQuery({
    queryKey: queryKeys.billing.fakeSession(sessionId),
    queryFn: () => api.get<FakeCheckoutSession>(`/billing/fake/sessions/${sessionId}`),
    enabled: Boolean(sessionId),
    retry: false,
  });
  const complete = useMutation({
    mutationFn: (outcome: 'success' | 'failure') =>
      api.post<FakeCheckoutResult>(`/billing/fake/sessions/${sessionId}/complete`, { outcome }),
    onSuccess: ({ redirectUrl }) => window.location.assign(redirectUrl),
  });

  if (!sessionId || session.isError) {
    return <EmptyState icon={CreditCard} title="Checkout not found" description="This checkout has expired or was already completed." />;
  }
  const data = session.data;
  return (
    <div className="mx-auto max-w-md py-10">
      <Card data-testid="fake-checkout">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FlaskConical className="size-5 text-primary" aria-hidden="true" />
            Test payment
          </CardTitle>
          <CardDescription>No real payment provider is configured, so this page stands in for one. No money moves.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {data ? (
            <>
              <div className="text-3xl font-semibold tabular-nums" data-testid="fake-checkout-amount">
                {formatMoney(data.amountMinor, data.currency)}
              </div>
              <p className="text-sm text-muted-foreground">
                {data.kind === 'addon'
                  ? 'Add-on pack, one-time payment.'
                  : `${data.planCode} plan, ${data.seats} seat${data.seats === 1 ? '' : 's'}, billed ${data.interval === 'year' ? 'annually' : 'monthly'}.`}
              </p>
            </>
          ) : (
            <Skeleton className="h-16 w-full" />
          )}
          {complete.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{complete.error instanceof Error ? complete.error.message : 'Payment failed'}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
        <CardFooter className="flex justify-between gap-2">
          <Button variant="outline" onClick={() => complete.mutate('failure')} disabled={!data || complete.isPending}>
            Decline
          </Button>
          <Button onClick={() => complete.mutate('success')} disabled={!data || complete.isPending}>
            Pay {data ? formatMoney(data.amountMinor, data.currency) : ''}
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
