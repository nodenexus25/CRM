'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { DashboardView } from '@/components/dashboards/dashboard-view';
import { WorkspaceOverview } from '@/components/dashboards/workspace-overview';
import { GettingStarted } from '@/components/onboarding/getting-started';
import { useSession } from '@/providers/session-provider';

/**
 * Role dashboards. `?d=<id>` opens a specific dashboard; without it the caller
 * lands on their role's home dashboard. Users with no reporting permission see
 * the workspace overview instead.
 */
export default function DashboardPage() {
  return (
    <Suspense fallback={null}>
      <DashboardRoute />
    </Suspense>
  );
}

function DashboardRoute() {
  const { has } = useSession();
  const searchParams = useSearchParams();
  const canReport = has('report:view_own') || has('report:view_team') || has('report:view_all');
  return (
    <div className="space-y-6">
      <GettingStarted />
      {canReport ? <DashboardView dashboardId={searchParams.get('d')} /> : <WorkspaceOverview />}
    </div>
  );
}
