'use client';

import { Suspense } from 'react';

import { FakeCheckout } from '@/components/billing/fake-checkout';

/** The fake payment provider's "hosted page" (development and tests only). */
export default function FakeCheckoutPage() {
  return (
    <Suspense>
      <FakeCheckout />
    </Suspense>
  );
}
