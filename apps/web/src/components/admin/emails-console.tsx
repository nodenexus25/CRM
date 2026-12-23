'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import type { TemplateEmailPreview, TemplateEmailSummary } from '@talentflow/types';

import { cn } from '@talentflow/ui';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { QueryState } from './console-ui';

/**
 * Console → Emails: the transactional set, rendered by the API exactly as it
 * is sent (same templates, layout and branding rules) from sample data.
 */
export function EmailsConsole() {
  const [selected, setSelected] = useState<string | null>(null);
  const list = useQuery({ queryKey: queryKeys.admin.emails, queryFn: () => api.get<TemplateEmailSummary[]>('/admin/emails') });
  const current = selected ?? list.data?.[0]?.template ?? null;
  const preview = useQuery({
    queryKey: queryKeys.admin.email(current ?? ''),
    queryFn: () => api.get<TemplateEmailPreview>(`/admin/emails/${current}`),
    enabled: Boolean(current),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Emails"
        description="Every transactional email, rendered from sample data. Emails about work in a workspace carry its logo and colour; account, billing, security and support mail carries ours."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Emails' }]}
      />
      <QueryState isPending={list.isPending} error={list.error}>
        <div className="grid gap-5 lg:grid-cols-[18rem_1fr]">
          <ul className="space-y-1" aria-label="Templates">
            {list.data?.map((email) => (
              <li key={email.template}>
                <button
                  type="button"
                  onClick={() => setSelected(email.template)}
                  aria-current={current === email.template ? 'true' : undefined}
                  className={cn(
                    'w-full rounded-md px-3 py-2 text-left text-sm hover:bg-accent',
                    current === email.template && 'bg-accent font-medium',
                  )}
                >
                  <span className="block">{email.subject}</span>
                  <span className="block text-xs text-muted-foreground">
                    {email.template}
                    {email.workspaceBranded ? ' · workspace brand' : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <QueryState isPending={preview.isPending && Boolean(current)} error={preview.error} height="h-96">
            {preview.data ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{preview.data.subject}</p>
                  <Badge variant={preview.data.workspaceBranded ? 'info' : 'muted'}>
                    {preview.data.workspaceBranded ? 'Workspace branding' : 'TalentFlow branding'}
                  </Badge>
                </div>
                <p className="text-sm text-muted-foreground">Sent when: {preview.data.description}</p>
                <Tabs defaultValue="html">
                  <TabsList>
                    <TabsTrigger value="html">HTML</TabsTrigger>
                    <TabsTrigger value="text">Plain text</TabsTrigger>
                  </TabsList>
                  <TabsContent value="html">
                    <iframe
                      title={`Preview of ${preview.data.template}`}
                      sandbox=""
                      srcDoc={preview.data.html}
                      className="h-[42rem] w-full rounded-lg border bg-white"
                    />
                  </TabsContent>
                  <TabsContent value="text">
                    <pre className="max-h-[42rem] overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/40 p-4 text-xs">{preview.data.text}</pre>
                  </TabsContent>
                </Tabs>
              </div>
            ) : null}
          </QueryState>
        </div>
      </QueryState>
    </div>
  );
}
