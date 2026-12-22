import type { Metadata } from 'next';

import { FeatureFlags } from '@/components/admin/feature-flags';

export const metadata: Metadata = { title: 'Feature flags' };

export default function AdminFlagsPage() {
  return <FeatureFlags />;
}
