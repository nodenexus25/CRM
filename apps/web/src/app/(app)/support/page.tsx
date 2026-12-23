'use client';

import { Suspense } from 'react';

import { SupportRequests } from '@/components/onboarding/support-requests';

/** `?ticket=<id>` opens a conversation, so the list reads search params (Suspense for the static shell). */
export default function SupportPage() {
  return (
    <Suspense fallback={null}>
      <SupportRequests />
    </Suspense>
  );
}
