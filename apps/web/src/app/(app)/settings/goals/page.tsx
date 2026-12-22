import { Suspense } from 'react';

import { GoalsBoard } from '@/components/goals/goals-board';

export const metadata = { title: 'Goals · Settings' };

/** Settings → Goals: the same board, framed for the people who set targets. */
export default function GoalSettingsPage() {
  return (
    <Suspense>
      <GoalsBoard settings />
    </Suspense>
  );
}
