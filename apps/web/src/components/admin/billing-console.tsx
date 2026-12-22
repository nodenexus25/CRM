'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { BillingDriftItem, WebhookEventItem } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

import { formatWhen, QueryState } from './console-ui';

const STATUSES = ['all', 'failed', 'received', 'processed', 'ignored'] as const;

const webhookVariant = (status: string) =>
  status === 'processed' ? 'success' : status === 'failed' ? 'destructive' : status === 'ignored' ? 'muted' : 'info';

/** Payment-provider webhooks (with replay) and what the nightly reconciliation found. */
export function BillingConsole() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<(typeof STATUSES)[number]>('all');
  const [page, setPage] = useState(1);
  const [openOnly, setOpenOnly] = useState(true);
  const params = { status: status === 'all' ? undefined : status, page, pageSize: 25 };

  const webhooks = useQuery({
    queryKey: queryKeys.admin.webhooks(params),
    queryFn: () => api.get<{ items: WebhookEventItem[]; total: number }>('/admin/billing/webhooks', { query: params }),
  });
  const drift = useQuery({
    queryKey: queryKeys.admin.drift(openOnly),
    queryFn: () => api.get<BillingDriftItem[]>('/admin/billing/drift', { query: { open: String(openOnly) } }),
  });
  const replay = useMutation({
    mutationFn: (id: string) => api.post(`/admin/billing/webhooks/${id}/replay`),
    onSuccess: () => {
      toast.success('Webhook queued for replay');
      void queryClient.invalidateQueries({ queryKey: ['admin', 'webhooks'] });
    },
    onError: (error) => toast.error(describeApiError(error, 'Could not replay')),
  });

  const pages = webhooks.data ? Math.max(1, Math.ceil(webhooks.data.total / 25)) : 1;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Webhooks & drift"
        description="Every provider event we received, and the differences between our subscriptions and the provider's."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Webhooks & drift' }]}
      />

      <section className="space-y-3" aria-label="Webhooks">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-base font-semibold">Webhooks</h2>
          {STATUSES.map((value) => (
            <Button key={value} size="sm" variant={status === value ? 'default' : 'outline'} aria-pressed={status === value} onClick={() => { setStatus(value); setPage(1); }}>
              {value}
            </Button>
          ))}
        </div>
        <QueryState isPending={webhooks.isPending} error={webhooks.error}>
          {!webhooks.data?.items.length ? (
            <EmptyState title="No webhooks" description="Provider events show up here as they arrive." />
          ) : (
            <div className="rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Event</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Workspace</TableHead>
                    <TableHead className="text-right">Attempts</TableHead>
                    <TableHead>Received</TableHead>
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {webhooks.data.items.map((event) => (
                    <TableRow key={event.id}>
                      <TableCell>
                        <p className="font-mono text-sm">{event.type}</p>
                        <p className="text-xs text-muted-foreground">
                          {event.provider} · {event.eventId}
                        </p>
                        {event.error ? <p className="text-xs text-destructive">{event.error}</p> : null}
                      </TableCell>
                      <TableCell>
                        <Badge variant={webhookVariant(event.status)}>{event.status}</Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{event.tenantId ?? '—'}</TableCell>
                      <TableCell className="text-right tabular-nums">{event.attempts}</TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">{formatWhen(event.receivedAt)}</TableCell>
                      <TableCell>
                        <Button size="sm" variant="outline" loading={replay.isPending && replay.variables === event.id} onClick={() => replay.mutate(event.id)}>
                          <RotateCcw className="size-4" aria-hidden="true" />
                          Replay
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </QueryState>
        {pages > 1 ? (
          <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
            <span>
              Page {page} of {pages}
            </span>
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        ) : null}
      </section>

      <section className="space-y-3" aria-label="Reconciliation drift">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-base font-semibold">Reconciliation drift</h2>
          <Button size="sm" variant={openOnly ? 'default' : 'outline'} aria-pressed={openOnly} onClick={() => setOpenOnly(true)}>
            Open
          </Button>
          <Button size="sm" variant={!openOnly ? 'default' : 'outline'} aria-pressed={!openOnly} onClick={() => setOpenOnly(false)}>
            All
          </Button>
        </div>
        <QueryState isPending={drift.isPending} error={drift.error}>
          {!drift.data?.length ? (
            <EmptyState title="No drift" description="The nightly reconciliation found our records and the provider's in agreement." />
          ) : (
            <div className="rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Workspace</TableHead>
                    <TableHead>Field</TableHead>
                    <TableHead>Ours</TableHead>
                    <TableHead>Provider</TableHead>
                    <TableHead>Detected</TableHead>
                    <TableHead>Outcome</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {drift.data.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="font-mono text-xs">{row.tenantId}</TableCell>
                      <TableCell className="font-mono text-xs">{row.field}</TableCell>
                      <TableCell>{row.ours ?? '—'}</TableCell>
                      <TableCell>{row.theirs ?? '—'}</TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">{formatWhen(row.detectedAt)}</TableCell>
                      <TableCell>{row.fixed ? <Badge variant="success">auto-fixed</Badge> : row.resolvedAt ? <Badge variant="muted">resolved</Badge> : <Badge variant="warning">open</Badge>}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </QueryState>
      </section>
    </div>
  );
}
