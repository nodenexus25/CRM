'use client';

import { useQuery } from '@tanstack/react-query';

import { api } from './api-client';
import { queryKeys } from './query-keys';

/**
 * Feature flags resolved for the current workspace (platform console → Feature
 * flags). A flag gates whether code is switched on yet; what the plan allows is
 * still `useEntitlements`. Unknown flags, and the moment before the first
 * answer, are `false`.
 */
export function useFeatureFlags() {
  return useQuery({
    queryKey: queryKeys.platform.features,
    queryFn: () => api.get<Record<string, boolean>>('/features'),
    staleTime: 60_000,
    retry: false,
  });
}

export function useFeature(key: string): boolean {
  return useFeatureFlags().data?.[key] ?? false;
}
