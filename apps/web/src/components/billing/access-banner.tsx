'use client';

import { AlertTriangle, Clock } from 'lucide-react';
import Link from 'next/link';

import { useEntitlements } from '@/lib/use-entitlements';
import { useSession } from '@/providers/session-provider';

const DAY_MS = 86_400_000;

/**
 * One line under the top bar when the workspace needs attention: read-only
 * (trial over, payment overdue) or a trial ending within three days.
 */
export function AccessBanner() {
  const { data } = useEntitlements();
  const { has } = useSession();
  if (!data?.managed) return null;
  const canManage = has('billing:manage');

  if (data.access !== 'full') {
    return (
      <div role="status" data-testid="access-banner" className="flex flex-wrap items-center gap-2 border-b border-warning/35 bg-warning/10 px-4 py-2 text-sm sm:px-6 lg:px-8">
        <AlertTriangle className="size-4 text-warning" aria-hidden="true" />
        <span className="font-medium">{data.accessReason ?? 'This workspace is read-only.'}</span>
        <span className="text-muted-foreground">
          {data.access === 'suspended'
            ? 'Only billing and exports are available until the subscription is restored.'
            : 'You can still view and export everything.'}
        </span>
        {canManage ? (
          <Link href="/settings/billing" className="ml-auto font-medium text-primary underline-offset-4 hover:underline">
            Choose a plan
          </Link>
        ) : null}
      </div>
    );
  }

  if (data.status === 'TRIALING' && data.trialEndsAt) {
    const daysLeft = Math.ceil((Date.parse(data.trialEndsAt) - Date.now()) / DAY_MS);
    if (daysLeft > 3) return null;
    return (
      <div role="status" data-testid="trial-banner" className="flex flex-wrap items-center gap-2 border-b border-info/30 bg-info/8 px-4 py-2 text-sm sm:px-6 lg:px-8">
        <Clock className="size-4 text-info" aria-hidden="true" />
        <span>
          Your free trial ends {daysLeft <= 0 ? 'today' : `in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`}.
        </span>
        {canManage ? (
          <Link href="/settings/billing" className="ml-auto font-medium text-primary underline-offset-4 hover:underline">
            Pick a plan
          </Link>
        ) : null}
      </div>
    );
  }
  return null;
}
