'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { ERROR_CODES, type UpgradeRequiredDetails } from '@talentflow/types';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { UPGRADE_REQUIRED_EVENT } from '@/lib/api-client';
import type { ApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const TITLES: Record<string, string> = {
  [ERROR_CODES.PLAN_LIMIT_REACHED]: 'You’ve reached a plan limit',
  [ERROR_CODES.FEATURE_NOT_IN_PLAN]: 'Not included in your plan',
  [ERROR_CODES.WORKSPACE_READ_ONLY]: 'Your workspace is read-only',
  [ERROR_CODES.TENANT_SUSPENDED]: 'Your workspace is suspended',
};

/**
 * Explains any 402 from the API, once, wherever it came from: the limit or
 * feature, the plan that would allow it, and a way to fix it. Everything the
 * workspace already has stays readable and exportable; the dialog says so.
 */
export function UpgradePrompt() {
  const queryClient = useQueryClient();
  const { has } = useSession();
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    function onUpgrade(event: Event) {
      setError((event as CustomEvent<ApiError>).detail);
      // Usage just changed (or access did); refresh meters and banners.
      void queryClient.invalidateQueries({ queryKey: queryKeys.entitlements.all });
    }
    window.addEventListener(UPGRADE_REQUIRED_EVENT, onUpgrade);
    return () => window.removeEventListener(UPGRADE_REQUIRED_EVENT, onUpgrade);
  }, [queryClient]);

  const details = (error?.details ?? {}) as Partial<UpgradeRequiredDetails>;
  const canManage = has('billing:manage');
  const title = (error && TITLES[error.code]) ?? 'Upgrade required';

  return (
    <Dialog open={Boolean(error)} onOpenChange={(open) => (open ? null : setError(null))}>
      <DialogContent className="sm:max-w-md" data-testid="upgrade-prompt">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" aria-hidden="true" />
            {title}
          </DialogTitle>
          <DialogDescription>{error?.message}</DialogDescription>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Nothing is lost: everything already in your workspace stays available to view and export.
          {canManage ? '' : ' Ask a workspace admin to change the plan.'}
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={() => setError(null)}>
            Not now
          </Button>
          {canManage ? (
            <Button asChild onClick={() => setError(null)}>
              <Link href="/settings/billing">
                {details.upgradeTo ? `See ${details.upgradeTo.name}` : 'Plans & usage'}
              </Link>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
