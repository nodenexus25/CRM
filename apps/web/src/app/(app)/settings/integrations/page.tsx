'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Mail, RefreshCw, Unplug } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { toast } from 'sonner';

import {
  INTEGRATION_RESULT_PARAM,
  MAILBOX_PROVIDER_LABELS,
  type ConnectMailboxResponse,
  type IntegrationsOverview,
  type MailboxConnectionView,
  type MailboxProvider,
  type UpdateMailboxRequest,
} from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

const RESULT_MESSAGES: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Account connected. The first sync is running.' },
  denied: { ok: false, text: 'Access was not granted, so nothing was connected.' },
  expired: { ok: false, text: 'That connection link expired. Start again.' },
  unavailable: { ok: false, text: 'That provider is not available on this workspace.' },
  failed: { ok: false, text: 'The provider refused the connection. Try again in a moment.' },
};

const STATUS_BADGE = {
  ACTIVE: { variant: 'success', label: 'Connected' },
  NEEDS_RECONNECT: { variant: 'warning', label: 'Reconnect needed' },
  DISCONNECTED: { variant: 'muted', label: 'Disconnected' },
} as const;

function when(value: string | null): string {
  return value ? new Date(value).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never';
}

function ConnectionCard({ connection }: { connection: MailboxConnectionView }) {
  const queryClient = useQueryClient();
  const labels = MAILBOX_PROVIDER_LABELS[connection.provider];
  const status = STATUS_BADGE[connection.status];
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.integrations.all });

  const update = useMutation({
    mutationFn: (body: UpdateMailboxRequest) => api.patch<MailboxConnectionView>(`/integrations/mailboxes/${connection.id}`, body),
    onSuccess: refresh,
    onError: (error) => toast.error(describeApiError(error)),
  });
  const sync = useMutation({
    mutationFn: () => api.post(`/integrations/mailboxes/${connection.id}/sync`),
    onSuccess: () => {
      toast.success('Sync started');
      setTimeout(() => void refresh(), 2_000);
    },
    onError: (error) => toast.error(describeApiError(error)),
  });
  const disconnect = useMutation({
    mutationFn: () => api.delete(`/integrations/mailboxes/${connection.id}`),
    onSuccess: () => {
      toast.success(`${labels.name} account disconnected`);
      void refresh();
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const toggles: { key: keyof UpdateMailboxRequest; label: string; hint: string; value: boolean }[] = [
    { key: 'mailSyncEnabled', label: `Sync ${labels.mail}`, hint: 'Copy mail to and from candidates into their timelines.', value: connection.mailSyncEnabled },
    { key: 'sendViaMailbox', label: `Send from ${labels.mail}`, hint: 'Email you write here goes out from your own mailbox.', value: connection.sendViaMailbox },
    { key: 'calendarSyncEnabled', label: `Sync ${labels.calendar}`, hint: 'Put interviews you are on in your calendar.', value: connection.calendarSyncEnabled },
  ];

  return (
    <Card data-testid={`mailbox-${connection.provider.toLowerCase()}`}>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            {labels.name}
            <Badge variant={status.variant}>{status.label}</Badge>
          </CardTitle>
          <CardDescription>{connection.emailAddress}</CardDescription>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => sync.mutate()} disabled={sync.isPending || connection.status !== 'ACTIVE'}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden />
            Sync now
          </Button>
          <ConfirmDialog
            trigger={
              <Button variant="outline" size="sm">
                <Unplug className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                Disconnect
              </Button>
            }
            title={`Disconnect ${connection.emailAddress}?`}
            description="TalentFlow stops reading this mailbox, removes the interviews it put in your calendar and gives up its access. Mail already on candidate timelines stays."
            confirmLabel="Disconnect"
            destructive
            onConfirm={async () => {
              await disconnect.mutateAsync();
            }}
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {connection.status === 'NEEDS_RECONNECT' ? (
          <p className="rounded-md bg-warning/10 px-3 py-2 text-sm">
            {labels.name} no longer accepts TalentFlow&apos;s access{connection.lastError ? ` (${connection.lastError})` : ''}. Connect the account again to resume.
          </p>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-3">
          {toggles.map((toggle) => (
            <div key={toggle.key} className="flex items-start gap-3">
              <Switch
                id={`${connection.id}-${toggle.key}`}
                checked={toggle.value}
                disabled={update.isPending}
                onCheckedChange={(checked) => update.mutate({ [toggle.key]: checked })}
              />
              <div className="space-y-0.5">
                <Label htmlFor={`${connection.id}-${toggle.key}`}>{toggle.label}</Label>
                <p className="text-xs text-muted-foreground">{toggle.hint}</p>
              </div>
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          {connection.messagesLinked} messages linked · mail synced {when(connection.lastMailSyncAt)} · calendar synced {when(connection.lastCalendarSyncAt)}
        </p>
      </CardContent>
    </Card>
  );
}

/** Settings → Integrations (Phase 6 / Module 5): your own Gmail / Outlook and calendar. */
export default function IntegrationsSettingsPage() {
  const router = useRouter();
  const overview = useQuery({
    queryKey: queryKeys.integrations.overview,
    queryFn: () => api.get<IntegrationsOverview>('/integrations/mailboxes'),
  });

  // The OAuth callback lands here with ?integration=<result>: say what happened, then tidy the URL.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get(INTEGRATION_RESULT_PARAM);
    if (!result) return;
    const message = RESULT_MESSAGES[result] ?? RESULT_MESSAGES.failed;
    if (message) (message.ok ? toast.success : toast.error)(message.text);
    router.replace('/settings/integrations');
  }, [router]);

  const connect = useMutation({
    mutationFn: (provider: MailboxProvider) => api.post<ConnectMailboxResponse>(`/integrations/mailboxes/${provider.toLowerCase()}/connect`),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (error) => toast.error(describeApiError(error)),
  });

  const connections = overview.data?.connections ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Integrations"
        description="Connect your own mailbox and calendar. Only mail to or from candidates is copied into TalentFlow; everything else stays in your inbox."
      />

      <div className="grid gap-4 md:grid-cols-2">
        {overview.isLoading
          ? [0, 1].map((index) => <Skeleton key={index} className="h-32" />)
          : (overview.data?.providers ?? []).map(({ provider, mode }) => {
              const labels = MAILBOX_PROVIDER_LABELS[provider];
              const connected = connections.find((entry) => entry.provider === provider);
              return (
                <Card key={provider}>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Mail className="h-4 w-4 text-primary" aria-hidden />
                      <CalendarDays className="h-4 w-4 text-primary" aria-hidden />
                      {labels.mail} &amp; {labels.calendar}
                      {mode === 'fake' ? <Badge variant="outline">Test mode</Badge> : null}
                    </CardTitle>
                    <CardDescription>
                      {mode === 'off'
                        ? `Not set up on this server yet. An administrator adds the ${labels.name} OAuth app to enable it.`
                        : `Two-way mail sync and interview events in ${labels.calendar}.`}
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <Button
                      onClick={() => connect.mutate(provider)}
                      disabled={mode === 'off' || connect.isPending || connected?.status === 'ACTIVE'}
                      variant={connected?.status === 'NEEDS_RECONNECT' ? 'default' : connected ? 'outline' : 'default'}
                    >
                      {connected?.status === 'ACTIVE' ? 'Connected' : connected ? `Reconnect ${labels.name}` : `Connect ${labels.name}`}
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
      </div>

      {overview.isError ? <p className="text-sm text-destructive">{describeApiError(overview.error)}</p> : null}

      {connections.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Your connected accounts</h2>
          {connections.map((connection) => (
            <ConnectionCard key={connection.id} connection={connection} />
          ))}
        </section>
      ) : null}
    </div>
  );
}
