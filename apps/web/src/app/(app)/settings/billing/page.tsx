'use client';

import { Suspense } from 'react';

import { BillingSettings } from '@/components/billing/billing-settings';

export default function BillingSettingsPage() {
  // `useSearchParams` (the ?checkout= return from the payment page) needs a boundary.
  return (
    <Suspense>
      <BillingSettings />
    </Suspense>
  );
}
