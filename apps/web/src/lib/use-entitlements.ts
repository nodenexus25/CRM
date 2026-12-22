'use client';

import { useQuery } from '@tanstack/react-query';

import type { EntitlementsView, FeatureKey, LimitKey, LimitStatus } from '@talentflow/types';

import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

export interface Entitlements {
  data: EntitlementsView | undefined;
  isPending: boolean;
  /** True while loading too: the API is the authority and answers 402 if not. */
  can: (feature: FeatureKey) => boolean;
  limit: (key: LimitKey) => LimitStatus | undefined;
  /** Writes are refused (trial ended, payment overdue, suspended). */
  readOnly: boolean;
}

/**
 * What the workspace's plan allows, with live usage (`GET /entitlements`).
 * Used to hide what the plan does not include and to show meters. Never a
 * security boundary: the API enforces every limit and feature itself.
 */
export function useEntitlements(): Entitlements {
  const { isAuthenticated, tenant } = useSession();
  const query = useQuery({
    queryKey: queryKeys.entitlements.view(),
    queryFn: () => api.get<EntitlementsView>('/entitlements'),
    enabled: isAuthenticated && Boolean(tenant),
    staleTime: 60_000,
  });
  const data = query.data;
  return {
    data,
    isPending: query.isPending,
    can: (feature) => (data ? data.features[feature] : true),
    limit: (key) => data?.limits[key],
    readOnly: data ? data.access !== 'full' : false,
  };
}
