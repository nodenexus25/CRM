'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, CalendarPlus, LogIn, PlayCircle } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { PlatformTenantDetail } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

import { dateOnly, formatUsd, formatWhen, QueryState } from './console-ui';
import { healthVariant, statusVariant } from './tenant-directory';

const FACTOR_LABELS: Record<string, { label: string; max: number }> = {
  adoption: { label: 'Adoption (active seats, 14 days)', max: 40 },
  activity: { label: 'Activity (core work, 30 days)', max: 25 },
  billing: { label: 'Billing standing', max: 15 },
  setup: { label: 'Setup', max: 10 },
  support: { label: 'Support (tickets, failed jobs)', max: 10 },
};

export function TenantDetailView({ tenantId }: { tenantId: string }) {
  const queryClient = useQueryClient();
  const { switchTenant } = useSession();
  const detail = useQuery({
    queryKey: queryKeys.admin.tenant(tenantId),
    queryFn: () => api.get<PlatformTenantDetail>(`/admin/tenants/${tenantId}`),
  });

  const [suspendOpen, setSuspendOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [trialOpen, setTrialOpen] = useState(false);
  const [days, setDays] = useState('14');
  const [note, setNote] = useState('');

  const onDone = (message: string) => (data: PlatformTenantDetail) => {
    queryClient.setQueryData(queryKeys.admin.tenant(tenantId), data);
    void queryClient.invalidateQueries({ queryKey: queryKeys.admin.tenantsAll });
    toast.success(message);
  };
  const onFail = (fallback: string) => (error: unknown) => toast.error(describeApiError(error, fallback));

  const suspend = useMutation({
    mutationFn: () => api.post<PlatformTenantDetail>(`/admin/tenants/${tenantId}/suspend`, { reason: reason.trim() }),
    onSuccess: (data) => {
      onDone('Workspace suspended')(data);
      setSuspendOpen(false);
      setReason('');
    },
    onError: onFail('Could not suspend'),
  });
  const unsuspend = useMutation({
    mutationFn: () => api.post<PlatformTenantDetail>(`/admin/tenants/${tenantId}/unsuspend`),
    onSuccess: onDone('Suspension lifted'),
    onError: onFail('Could not lift the suspension'),
  });
  const extend = useMutation({
    mutationFn: () => api.post<PlatformTenantDetail>(`/admin/tenants/${tenantId}/extend-trial`, { days: Number(days) }),
    onSuccess: (data) => {
      onDone('Trial extended')(data);
      setTrialOpen(false);
    },
    onError: onFail('Could not extend the trial'),
  });
  const addNote = useMutation({
    mutationFn: () => api.post(`/admin/tenants/${tenantId}/notes`, { body: note.trim() }),
    onSuccess: () => {
      setNote('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.admin.tenant(tenantId) });
      toast.success('Note added');
    },
    onError: onFail('Could not add the note'),
  });

  const data = detail.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title={data?.name ?? 'Workspace'}
        description={data ? `${data.slug} · ${data.id}` : undefined}
        breadcrumbs={[{ label: 'Platform' }, { label: 'Workspaces', href: '/admin/tenants' }, { label: data?.name ?? '…' }]}
        actions={
          data ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => void switchTenant(data.id)}>
                <LogIn className="size-4" aria-hidden="true" />
                Open workspace
              </Button>
              {data.subscription?.status === 'TRIALING' ? (
                <Button variant="outline" onClick={() => setTrialOpen(true)}>
                  <CalendarPlus className="size-4" aria-hidden="true" />
                  Extend trial
                </Button>
              ) : null}
              {data.status === 'SUSPENDED' ? (
                <ConfirmDialog
                  trigger={
                    <Button variant="outline">
                      <PlayCircle className="size-4" aria-hidden="true" />
                      Lift suspension
                    </Button>
                  }
                  title="Lift the suspension?"
                  description="Members can sign in again straight away. The change is written to the workspace's audit log."
                  confirmLabel="Lift suspension"
                  onConfirm={() => unsuspend.mutateAsync().then(() => undefined)}
                />
              ) : (
                <Button variant="destructive" onClick={() => setSuspendOpen(true)}>
                  <Ban className="size-4" aria-hidden="true" />
                  Suspend
                </Button>
              )}
            </div>
          ) : null
        }
      />

      <QueryState isPending={detail.isPending} error={detail.error} height="h-96">
        {data ? (
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  <Badge variant={statusVariant(data.status)}>{data.status.replace('_', ' ').toLowerCase()}</Badge>
                  {data.subscription ? (
                    <span>
                      {data.subscription.planCode} v{data.subscription.planVersion ?? '—'} · {data.subscription.seats} seats ·{' '}
                      {data.subscription.interval.toLowerCase()} · {data.subscription.provider.toLowerCase()}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">No subscription</span>
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
                <Fact label="MRR" value={data.subscription ? `${formatUsd(data.mrrUsdCents)} (${data.subscription.currency} ${(data.subscription.mrrMinor / 100).toFixed(2)})` : '—'} />
                <Fact label="Subscription status" value={data.subscription?.status ?? '—'} />
                <Fact label="Trial ends" value={data.subscription?.trialEndsAt ? dateOnly.format(new Date(data.subscription.trialEndsAt)) : '—'} />
                <Fact label="Period ends" value={data.subscription?.currentPeriodEnd ? dateOnly.format(new Date(data.subscription.currentPeriodEnd)) : '—'} />
                <Fact label="Past due since" value={data.subscription?.pastDueSince ? dateOnly.format(new Date(data.subscription.pastDueSince)) : '—'} />
                <Fact label="Cancels at period end" value={data.subscription?.cancelAtPeriodEnd ? 'Yes' : 'No'} />
                <Fact label="Created" value={dateOnly.format(new Date(data.createdAt))} />
                <Fact label="Onboarded" value={data.onboardedAt ? dateOnly.format(new Date(data.onboardedAt)) : 'Not yet'} />
                <Fact label="Last active" value={formatWhen(data.lastActiveAt)} />
                <Fact label="Custom domain" value={data.primaryDomain ?? '—'} />
                {data.suspendedReason ? <Fact label="Suspended because" value={data.suspendedReason} /> : null}
                {data.deletionRequestedFor || data.deletionScheduledAt ? (
                  <Fact label="Deletion scheduled" value={formatWhen(data.deletionRequestedFor ?? data.deletionScheduledAt)} />
                ) : null}
                <Fact label="Open support tickets" value={String(data.openTickets)} />
                <Fact label="Flags on" value={data.flags.length ? data.flags.join(', ') : 'None'} />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center justify-between text-base">
                  Health
                  <Badge variant={healthVariant(data.health?.score ?? null)}>{data.health?.score ?? '—'} / 100</Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {data.health
                  ? Object.entries(data.health.factors).map(([key, value]) => (
                      <div key={key} className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">{FACTOR_LABELS[key]?.label ?? key}</span>
                        <span className="tabular-nums">
                          {value} / {FACTOR_LABELS[key]?.max ?? '?'}
                        </span>
                      </div>
                    ))
                  : null}
              </CardContent>
            </Card>

            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="text-base">Usage against the plan</CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableBody>
                    {Object.entries(data.usage).map(([key, meter]) => (
                      <TableRow key={key}>
                        <TableCell>{key}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {meter.used.toLocaleString()} / {meter.limit === null ? '∞' : meter.limit.toLocaleString()}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <p className="mt-3 text-xs text-muted-foreground">
                  {data.counts.candidates.toLocaleString()} candidates · {data.counts.jobs} jobs · {data.counts.clients} clients ·{' '}
                  {data.counts.applications} applications · {data.counts.placements} placements
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Admins</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                {data.admins.map((admin) => (
                  <div key={admin.id}>
                    <p className="font-medium">
                      {admin.name} {admin.twoFactor ? <Badge variant="success">2FA</Badge> : <Badge variant="warning">no 2FA</Badge>}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {admin.email} · last sign-in {formatWhen(admin.lastLoginAt)}
                    </p>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="text-base">Recent activity in the workspace</CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>When</TableHead>
                      <TableHead>Who</TableHead>
                      <TableHead>What</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.recentAudit.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="whitespace-nowrap text-muted-foreground">{formatWhen(row.createdAt)}</TableCell>
                        <TableCell>
                          {row.actorEmail ?? 'system'} {row.isImpersonated ? <Badge variant="warning">staff</Badge> : null}
                        </TableCell>
                        <TableCell>{row.description ?? `${row.action} ${row.entity}`}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Internal notes</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <form
                  className="space-y-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (note.trim()) addNote.mutate();
                  }}
                >
                  <Label htmlFor="tenant-note" className="sr-only">
                    New note
                  </Label>
                  <Textarea id="tenant-note" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Only platform staff see these." rows={3} maxLength={4000} />
                  <Button type="submit" size="sm" loading={addNote.isPending} disabled={!note.trim()}>
                    Add note
                  </Button>
                </form>
                {data.notes.map((item) => (
                  <div key={item.id} className="rounded-md border p-2">
                    <p className="whitespace-pre-wrap">{item.body}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {item.authorEmail} · {formatWhen(item.createdAt)}
                    </p>
                  </div>
                ))}
              </CardContent>
            </Card>

            {data.mrrHistory.length ? (
              <Card className="lg:col-span-3">
                <CardHeader>
                  <CardTitle className="text-base">MRR by month</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-4 text-sm">
                  {data.mrrHistory.map((row) => (
                    <div key={row.month}>
                      <p className="text-xs text-muted-foreground">{row.month}</p>
                      <p className="tabular-nums">{formatUsd(row.mrrUsdCents)}</p>
                    </div>
                  ))}
                </CardContent>
              </Card>
            ) : null}
          </div>
        ) : null}
      </QueryState>

      <Dialog open={suspendOpen} onOpenChange={setSuspendOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Suspend {data?.name}?</DialogTitle>
            <DialogDescription>
              Every member is signed out on their next request and cannot sign in until the suspension is lifted. The reason is written to the
              workspace's audit log.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="suspend-reason">Reason</Label>
            <Textarea id="suspend-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={500} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSuspendOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={reason.trim().length < 3} loading={suspend.isPending} onClick={() => suspend.mutate()}>
              Suspend workspace
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={trialOpen} onOpenChange={setTrialOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Extend the trial</DialogTitle>
            <DialogDescription>Adds days to the current trial end (or to today, if it has already ended). 1–60 days.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="trial-days">Days</Label>
            <Input id="trial-days" type="number" min={1} max={60} value={days} onChange={(event) => setDays(event.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTrialOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!(Number(days) >= 1 && Number(days) <= 60)}
              loading={extend.isPending}
              onClick={() => extend.mutate()}
            >
              Extend trial
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="break-words">{value}</p>
    </div>
  );
}
