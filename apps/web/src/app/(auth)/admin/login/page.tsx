import type { Metadata } from 'next';
import { Suspense } from 'react';

import { AdminLoginForm } from '@/components/admin/admin-login-form';
import { LoadingState } from '@/components/ui/spinner';

export const metadata: Metadata = { title: 'Platform sign-in', robots: { index: false, follow: false } };

export default function AdminLoginPage() {
  return (
    <div className="space-y-6">
      <header className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight">Platform console</h1>
        <p className="text-sm text-muted-foreground">
          For TalentFlow staff. Two-factor authentication is required, and the session ends after a few hours.
        </p>
      </header>

      <Suspense fallback={<LoadingState label="Loading sign-in…" />}>
        <AdminLoginForm />
      </Suspense>
    </div>
  );
}
