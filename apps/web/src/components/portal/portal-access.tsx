'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, DoorOpen, Send } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  CLIENT_FEEDBACK_DECISION_LABELS,
  PORTAL_LINK_DAYS,
  type CandidateDetail,
  type ClientDetail,
  type ClientFeedbackView,
  type CreatePortalAccessRequest,
  type CreatedPortalAccess,
  type PortalAccessView,
} from '@talentflow/types';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

type Days = (typeof PORTAL_LINK_DAYS)[number];

function accessState(access: PortalAccessView): { label: string; variant: 'success' | 'muted' | 'warning' } {
  if (access.revokedAt) return { label: 'Revoked', variant: 'muted' };
  if (new Date(access.expiresAt).getTime() <= Date.now()) return { label: 'Expired', variant: 'muted' };
  return { label: 'Active', variant: 'success' };
}

function shortDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
}

function AccessList({ items, onRevoke, showName }: { items: PortalAccessView[]; onRevoke: (id: string) => void; showName?: boolean }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">No portal links yet.</p>;
  return (
    <ul className="divide-y rounded-md border text-sm">
      {items.map((access) => {
        const state = accessState(access);
        return (
          <li key={access.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5" data-testid="portal-access-row">
            <div className="space-y-0.5">
              <p className="flex items-center gap-2">
                {showName ? <span className="font-medium">{access.name}</span> : null}
                <span className="text-muted-foreground">{access.email}</span>
                <Badge variant={state.variant}>{state.label}</Badge>
                {access.origin === 'SELF_SERVE' ? <Badge variant="outline">Asked for it</Badge> : null}
              </p>
              <p className="text-xs text-muted-foreground">
                {access.createdBy ? `By ${access.createdBy.fullName} · ` : ''}created {shortDate(access.createdAt)} · expires {shortDate(access.expiresAt)} · last opened {shortDate(access.lastUsedAt)}
              </p>
            </div>
            {state.label === 'Active' ? (
              <Button variant="ghost" size="sm" onClick={() => onRevoke(access.id)}>
                Revoke
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function LinkDialog({ created, onClose }: { created: CreatedPortalAccess | null; onClose: () => void }) {
  return (
    <Dialog open={Boolean(created)} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{created?.emailed ? 'Portal link sent' : 'Portal link'}</DialogTitle>
          <DialogDescription>
            {created?.emailed ? `We emailed it to ${created.access.email}. ` : ''}This is the only time the link is shown. Anyone who has it can open the portal until it expires or you revoke it.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Input readOnly value={created?.url ?? ''} className="font-mono text-xs" data-testid="portal-link-url" />
          <Button variant="outline" size="icon" aria-label="Copy link" onClick={() => void navigator.clipboard?.writeText(created?.url ?? '').then(() => toast.success('Copied'))}>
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

function DaysSelect({ value, onChange, id }: { value: Days; onChange: (days: Days) => void; id: string }) {
  return (
    <Select value={String(value)} onValueChange={(next) => onChange(Number(next) as Days)}>
      <SelectTrigger id={id} className="w-36">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {PORTAL_LINK_DAYS.map((days) => (
          <SelectItem key={days} value={String(days)}>
            {days} days
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Candidate profile → "Portal access": send or copy a link, see and revoke existing ones. */
export function CandidatePortalButton({ candidate }: { candidate: CandidateDetail }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<Days>(30);
  const [created, setCreated] = useState<CreatedPortalAccess | null>(null);
  const key = queryKeys.portal.candidate(candidate.id);
  const list = useQuery({ queryKey: key, queryFn: () => api.get<PortalAccessView[]>(`/candidates/${candidate.id}/portal-access`), enabled: open });

  const create = useMutation({
    mutationFn: (body: CreatePortalAccessRequest) => api.post<CreatedPortalAccess>(`/candidates/${candidate.id}/portal-access`, body),
    onSuccess: (result) => {
      setCreated(result);
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/candidates/${candidate.id}/portal-access/${id}`),
    onSuccess: () => {
      toast.success('Link revoked');
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="outline" size="sm">
            <DoorOpen className="size-4" aria-hidden="true" />
            Portal access
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Candidate portal</DialogTitle>
            <DialogDescription>
              {candidate.fullName} can follow their applications, see interviews, update their details, send a new résumé and withdraw. Jobs they were only sourced for stay hidden.
            </DialogDescription>
          </DialogHeader>
          {candidate.email ? (
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="candidate-portal-days">Link works for</Label>
                <DaysSelect id="candidate-portal-days" value={days} onChange={setDays} />
              </div>
              <Button onClick={() => create.mutate({ expiresInDays: days, send: true })} disabled={create.isPending}>
                <Send className="size-4" aria-hidden="true" />
                Email a link
              </Button>
              <Button variant="outline" onClick={() => create.mutate({ expiresInDays: days, send: false })} disabled={create.isPending}>
                Copy a link instead
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Add an email address to this candidate to give them portal access.</p>
          )}
          {list.isLoading ? <Skeleton className="h-20" /> : <AccessList items={list.data ?? []} onRevoke={(id) => revoke.mutate(id)} />}
        </DialogContent>
      </Dialog>
      <LinkDialog created={created} onClose={() => setCreated(null)} />
    </>
  );
}

/** Client detail → "Portal" tab: invite contacts, manage links, read feedback. */
export function ClientPortalPanel({ client, canManage }: { client: ClientDetail; canManage: boolean }) {
  const queryClient = useQueryClient();
  const [days, setDays] = useState<Days>(30);
  const [created, setCreated] = useState<CreatedPortalAccess | null>(null);
  const accessKey = queryKeys.portal.client(client.id);
  const access = useQuery({ queryKey: accessKey, queryFn: () => api.get<PortalAccessView[]>(`/clients/${client.id}/portal-access`), enabled: canManage });
  const feedback = useQuery({
    queryKey: queryKeys.portal.clientFeedback(client.id),
    queryFn: () => api.get<ClientFeedbackView[]>(`/clients/${client.id}/client-feedback`),
  });

  const invite = useMutation({
    mutationFn: (input: { contactId: string; send: boolean }) =>
      api.post<CreatedPortalAccess>(`/clients/${client.id}/contacts/${input.contactId}/portal-access`, { expiresInDays: days, send: input.send }),
    onSuccess: (result) => {
      setCreated(result);
      void queryClient.invalidateQueries({ queryKey: accessKey });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/clients/${client.id}/portal-access/${id}`),
    onSuccess: () => {
      toast.success('Link revoked');
      void queryClient.invalidateQueries({ queryKey: accessKey });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const upgrade = invite.error instanceof ApiError && invite.error.status === 402;

  return (
    <div className="space-y-4">
      {canManage ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Client portal</CardTitle>
            <CardDescription>Contacts see the candidates submitted to {client.name}&apos;s jobs, open the submission profile (contact details hidden as you chose) and send feedback or interview requests.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {upgrade ? <p className="rounded-md bg-warning/10 px-3 py-2 text-sm">{describeApiError(invite.error)}</p> : null}
            <div className="flex items-end gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="client-portal-days">Links work for</Label>
                <DaysSelect id="client-portal-days" value={days} onChange={setDays} />
              </div>
            </div>
            {client.contacts.length === 0 ? <p className="text-sm text-muted-foreground">Add a contact to invite them.</p> : null}
            <ul className="divide-y rounded-md border text-sm">
              {client.contacts.map((contact) => (
                <li key={contact.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                  <span>
                    <span className="font-medium">{contact.fullName}</span>
                    <span className="text-muted-foreground"> · {contact.email ?? 'no email'}</span>
                  </span>
                  <span className="flex gap-2">
                    <Button size="sm" variant="outline" disabled={!contact.email || invite.isPending} onClick={() => invite.mutate({ contactId: contact.id, send: true })}>
                      Email invite
                    </Button>
                    <Button size="sm" variant="ghost" disabled={!contact.email || invite.isPending} onClick={() => invite.mutate({ contactId: contact.id, send: false })}>
                      Copy link
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">Links</h3>
              {access.isLoading ? <Skeleton className="h-20" /> : <AccessList items={access.data ?? []} onRevoke={(id) => revoke.mutate(id)} showName />}
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Feedback from the portal</CardTitle>
        </CardHeader>
        <CardContent>
          {feedback.isLoading ? <Skeleton className="h-16" /> : null}
          {feedback.data?.length === 0 ? <p className="text-sm text-muted-foreground">No feedback yet.</p> : null}
          <ul className="space-y-2 text-sm">
            {(feedback.data ?? []).map((entry) => (
              <li key={entry.id}>
                <span className="font-medium">{CLIENT_FEEDBACK_DECISION_LABELS[entry.decision]}</span>
                {entry.comment ? ` — ${entry.comment}` : ''}
                {entry.availability ? <span className="text-muted-foreground"> (available: {entry.availability})</span> : null}
                <span className="text-xs text-muted-foreground">
                  {' '}
                  · {entry.contactName ?? 'Client'}, {shortDate(entry.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <LinkDialog created={created} onClose={() => setCreated(null)} />
    </div>
  );
}
