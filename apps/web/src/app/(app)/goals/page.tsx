import { Suspense } from 'react';

import { GoalsBoard } from '@/components/goals/goals-board';

export const metadata = { title: 'Goals' };

export default function GoalsPage() {
  return (
    <Suspense>
      <GoalsBoard />
    </Suspense>
  );
}
