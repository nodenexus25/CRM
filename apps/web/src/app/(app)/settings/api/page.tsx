'use client';

import { BookOpen } from 'lucide-react';

import { ApiKeysCard } from '@/components/developer/api-keys-card';
import { WebhooksCard } from '@/components/developer/webhooks-card';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardContent } from '@/components/ui/card';
import { apiBaseUrl } from '@/lib/env';
import { useSession } from '@/providers/session-provider';

/** Settings → API & webhooks (Phase 6 / Module 4). */
export default function ApiSettingsPage() {
  const { has } = useSession();
  const openApiUrl = `${apiBaseUrl}/open/openapi.json`;

  return (
    <div className="space-y-6">
      <PageHeader title="API & webhooks" description="Connect TalentFlow to your own tools with the REST API and signed webhooks." />

      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 py-4 text-sm">
          <BookOpen className="h-4 w-4 text-primary" aria-hidden />
          <span>
            Base URL <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{apiBaseUrl}/open</code>. Send your key as{' '}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">Authorization: Bearer tf_live_…</code>.
          </span>
          <a href={openApiUrl} target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">
            OpenAPI reference
          </a>
        </CardContent>
      </Card>

      <ApiKeysCard />
      {has('tenant:manage_settings') ? <WebhooksCard /> : null}
    </div>
  );
}
