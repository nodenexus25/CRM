'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus, RotateCcw, Send, Webhook } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_EVENTS,
  type CreateWebhookRequest,
  type Paginated,
  type UpdateWebhookRequest,
  type WebhookDeliveryDetail,
  type WebhookDeliveryView,
  type WebhookEndpointView,
  type WebhookEvent,
  type WebhookWithSecret,
} from '@talentflow/types';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

const DELIVERY_VARIANT = { PENDING: 'info', SUCCEEDED: 'success', FAILED: 'destructive' } as const;

function when(value: string | null): string {
  return value ? new Date(value).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
}

function SecretDialog({ secret, onClose }: { secret: string | null; onClose: () => void }) {
  return (
    <Dialog open={Boolean(secret)} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Signing secret</DialogTitle>
          <DialogDescription>
            Shown once. Your receiver uses it to check the X-TalentFlow-Signature header on every delivery.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Input readOnly value={secret ?? ''} className="font-mono text-xs" data-testid="webhook-secret" />
          <Button
            variant="outline"
            size="icon"
            aria-label="Copy secret"
            onClick={() => void navigator.clipboard?.writeText(secret ?? '').then(() => toast.success('Copied'))}
          >
            <Copy className="h-4 w-4" aria-hidden />
          </Button>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeliveryLog({ endpointId }: { endpointId: string }) {
  const queryClient = useQueryClient();
  const deliveries = useQuery({
    queryKey: queryKeys.openApi.deliveries(endpointId),
    queryFn: () => api.get<Paginated<WebhookDeliveryView>>(`/webhooks/${endpointId}/deliveries`, { query: { pageSize: 20 } }),
    refetchInterval: (query) => (query.state.data?.items.some((item) => item.status === 'PENDING') ? 3000 : false),
  });
  const [detail, setDetail] = useState<WebhookDeliveryDetail | null>(null);

  const open = useMutation({
    mutationFn: (id: string) => api.get<WebhookDeliveryDetail>(`/webhooks/${endpointId}/deliveries/${id}`),
    onSuccess: setDetail,
    onError: (error) => toast.error(describeApiError(error)),
  });
  const replay = useMutation({
    mutationFn: (id: string) => api.post<WebhookDeliveryView>(`/webhooks/${endpointId}/deliveries/${id}/replay`),
    onSuccess: () => {
      toast.success('Queued again');
      void queryClient.invalidateQueries({ queryKey: queryKeys.openApi.deliveries(endpointId) });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  if (deliveries.isLoading) return <Skeleton className="h-16 w-full" />;
  const items = deliveries.data?.items ?? [];
  if (items.length === 0) return <p className="text-xs text-muted-foreground">No deliveries yet.</p>;

  return (
    <>
      <ul className="divide-y rounded-md border text-xs" data-testid={`deliveries-${endpointId}`}>
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <button type="button" className="flex min-w-0 items-center gap-2 text-left hover:underline" onClick={() => open.mutate(item.id)}>
              <Badge variant={DELIVERY_VARIANT[item.status]}>{item.status.toLowerCase()}</Badge>
              <span className="font-medium">{item.event}</span>
              <span className="text-muted-foreground">
                {when(item.createdAt)} · {item.responseStatus ?? '—'} · {item.attempts} attempt{item.attempts === 1 ? '' : 's'}
                {item.error ? ` · ${item.error}` : ''}
              </span>
            </button>
            {item.status !== 'PENDING' ? (
              <Button variant="ghost" size="sm" onClick={() => replay.mutate(item.id)} disabled={replay.isPending}>
                <RotateCcw className="mr-1 h-3 w-3" aria-hidden /> Replay
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <Dialog open={Boolean(detail)} onOpenChange={(next) => (next ? undefined : setDetail(null))}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{detail?.event}</DialogTitle>
            <DialogDescription>
              {detail ? `${detail.status.toLowerCase()} · ${detail.responseStatus ?? 'no answer'} · ${detail.durationMs ?? '—'} ms` : ''}
            </DialogDescription>
          </DialogHeader>
          <Label>Payload</Label>
          <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs">{detail ? JSON.stringify(detail.payload, null, 2) : ''}</pre>
          {detail?.responseBody ? (
            <>
              <Label>Response</Label>
              <pre className="max-h-32 overflow-auto rounded-md bg-muted p-3 text-xs">{detail.responseBody}</pre>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Webhook endpoints and their delivery log (Phase 6 / Module 4). Admins only. */
export function WebhooksCard() {
  const queryClient = useQueryClient();
  const endpoints = useQuery({ queryKey: queryKeys.openApi.webhooks, queryFn: () => api.get<WebhookEndpointView[]>('/webhooks') });
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>(['candidate.created', 'application.stage_changed']);
  const [secret, setSecret] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: queryKeys.openApi.all });

  const create = useMutation({
    mutationFn: (input: CreateWebhookRequest) => api.post<WebhookWithSecret>('/webhooks', input),
    onSuccess: (result) => {
      setOpen(false);
      setUrl('');
      setDescription('');
      setSecret(result.secret);
      refresh();
    },
    onError: (error) => toast.error(describeApiError(error)),
  });
  const update = useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateWebhookRequest }) => api.patch<WebhookEndpointView>(`/webhooks/${id}`, input),
    onSuccess: refresh,
    onError: (error) => toast.error(describeApiError(error)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/webhooks/${id}`),
    onSuccess: () => {
      toast.success('Endpoint deleted');
      refresh();
    },
    onError: (error) => toast.error(describeApiError(error)),
  });
  const rotate = useMutation({
    mutationFn: (id: string) => api.post<WebhookWithSecret>(`/webhooks/${id}/rotate-secret`),
    onSuccess: (result) => setSecret(result.secret),
    onError: (error) => toast.error(describeApiError(error)),
  });
  const test = useMutation({
    mutationFn: (id: string) => api.post<WebhookDeliveryDetail>(`/webhooks/${id}/test`),
    onSuccess: (result) => {
      if (result.status === 'SUCCEEDED') toast.success(`Test delivered (${result.responseStatus})`);
      else toast.error(`Test failed: ${result.error ?? 'no answer'}`);
      setExpanded(result.endpointId);
      refresh();
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const toggleEvent = (event: WebhookEvent, checked: boolean) =>
    setEvents((current) => (checked ? [...new Set([...current, event])] : current.filter((entry) => entry !== event)));

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2 text-base">
            <Webhook className="h-4 w-4 text-primary" aria-hidden /> Webhooks
          </CardTitle>
          <CardDescription>
            We POST a signed JSON event to your HTTPS endpoint when something changes, and retry for about two hours if it
            does not answer 2xx. Payloads carry ids, not contact details.
          </CardDescription>
        </div>
        <Button size="sm" onClick={() => setOpen(true)}>
          <Plus className="mr-1 h-4 w-4" aria-hidden /> Add endpoint
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {endpoints.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : endpoints.data && endpoints.data.length > 0 ? (
          endpoints.data.map((endpoint) => (
            <div key={endpoint.id} className="space-y-3 rounded-md border p-3" data-testid={`webhook-${endpoint.id}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="break-all font-mono text-sm">{endpoint.url}</div>
                  <div className="text-xs text-muted-foreground">
                    {endpoint.description ? `${endpoint.description} · ` : ''}
                    {endpoint.events.join(', ')}
                  </div>
                  {endpoint.disabledReason && !endpoint.enabled ? (
                    <div className="text-xs text-destructive">{endpoint.disabledReason}</div>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    checked={endpoint.enabled}
                    aria-label={endpoint.enabled ? 'Turn endpoint off' : 'Turn endpoint on'}
                    onCheckedChange={(enabled) => update.mutate({ id: endpoint.id, input: { enabled } })}
                  />
                  <Button variant="outline" size="sm" onClick={() => test.mutate(endpoint.id)} disabled={test.isPending}>
                    <Send className="mr-1 h-3 w-3" aria-hidden /> Send test
                  </Button>
                  <ConfirmDialog
                    trigger={
                      <Button variant="ghost" size="sm">
                        New secret
                      </Button>
                    }
                    title="Replace the signing secret?"
                    description="Deliveries are signed with the new secret straight away. Update your receiver first."
                    confirmLabel="Replace secret"
                    onConfirm={() => rotate.mutateAsync(endpoint.id).then(() => undefined)}
                  />
                  <ConfirmDialog
                    trigger={
                      <Button variant="ghost" size="sm" className="text-destructive">
                        Delete
                      </Button>
                    }
                    title="Delete this endpoint?"
                    description="It stops receiving events and its delivery log is deleted."
                    confirmLabel="Delete endpoint"
                    destructive
                    onConfirm={() => remove.mutateAsync(endpoint.id).then(() => undefined)}
                  />
                </div>
              </div>
              <button
                type="button"
                className="text-xs font-medium text-primary hover:underline"
                onClick={() => setExpanded((current) => (current === endpoint.id ? null : endpoint.id))}
              >
                {expanded === endpoint.id ? 'Hide deliveries' : 'Show deliveries'}
              </button>
              {expanded === endpoint.id ? <DeliveryLog endpointId={endpoint.id} /> : null}
            </div>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">No endpoints yet.</p>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a webhook endpoint</DialogTitle>
            <DialogDescription>The URL must be public and use https.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="webhook-url">Endpoint URL</Label>
              <Input id="webhook-url" value={url} placeholder="https://example.com/talentflow" onChange={(event) => setUrl(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="webhook-description">Description (optional)</Label>
              <Input id="webhook-description" value={description} maxLength={200} onChange={(event) => setDescription(event.target.value)} />
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Events</legend>
              {WEBHOOK_EVENTS.map((event) => (
                <label key={event} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={events.includes(event)}
                    onCheckedChange={(checked) => toggleEvent(event, checked === true)}
                    aria-label={WEBHOOK_EVENT_LABELS[event]}
                  />
                  <span>{WEBHOOK_EVENT_LABELS[event]}</span>
                  <code className="text-xs text-muted-foreground">{event}</code>
                </label>
              ))}
            </fieldset>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => create.mutate({ url: url.trim(), description: description.trim() || null, events, enabled: true })}
              disabled={!url.trim() || events.length === 0 || create.isPending}
            >
              Add endpoint
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
    </Card>
  );
}
