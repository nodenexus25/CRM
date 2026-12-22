'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Megaphone, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { AnnouncementAdminItem } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

import { formatWhen, QueryState } from './console-ui';

type Level = AnnouncementAdminItem['level'];

interface Draft {
  id: string | null;
  title: string;
  body: string;
  level: Level;
  plans: string;
  tenantIds: string;
  permission: string;
  linkUrl: string;
  linkLabel: string;
  startsAt: string;
  endsAt: string;
  dismissible: boolean;
}

const toLocalInput = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '');
const list = (value: string) => value.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
const EMPTY: Draft = { id: null, title: '', body: '', level: 'info', plans: '', tenantIds: '', permission: '', linkUrl: '', linkLabel: '', startsAt: '', endsAt: '', dismissible: true };

function stateOf(item: AnnouncementAdminItem): { label: string; variant: 'success' | 'muted' | 'info' } {
  const now = Date.now();
  if (Date.parse(item.startsAt) > now) return { label: 'scheduled', variant: 'info' };
  if (item.endsAt && Date.parse(item.endsAt) <= now) return { label: 'ended', variant: 'muted' };
  return { label: 'live', variant: 'success' };
}

/** In-app announcements: a bar at the top of the app, targeted by plan, workspace and permission. */
export function AnnouncementsConsole() {
  const queryClient = useQueryClient();
  const items = useQuery({ queryKey: queryKeys.admin.announcements, queryFn: () => api.get<AnnouncementAdminItem[]>('/admin/announcements') });
  const [draft, setDraft] = useState<Draft | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.admin.announcements });

  const save = useMutation({
    mutationFn: (value: Draft) => {
      const body = {
        title: value.title,
        body: value.body,
        level: value.level,
        plans: list(value.plans).map((plan) => plan.toUpperCase()),
        tenantIds: list(value.tenantIds),
        permission: value.permission.trim() || null,
        linkUrl: value.linkUrl.trim() || null,
        linkLabel: value.linkLabel.trim() || null,
        startsAt: value.startsAt ? new Date(value.startsAt).toISOString() : undefined,
        endsAt: value.endsAt ? new Date(value.endsAt).toISOString() : null,
        dismissible: value.dismissible,
      };
      return value.id ? api.put(`/admin/announcements/${value.id}`, body) : api.post('/admin/announcements', body);
    },
    onSuccess: () => {
      void invalidate();
      setDraft(null);
      toast.success('Announcement saved');
    },
    onError: (error) => toast.error(describeApiError(error, 'Could not save the announcement')),
  });
  const end = useMutation({
    mutationFn: (id: string) => api.post(`/admin/announcements/${id}/end`),
    onSuccess: () => {
      void invalidate();
      toast.success('Announcement ended');
    },
    onError: (error) => toast.error(describeApiError(error, 'Could not end it')),
  });

  const edit = (item: AnnouncementAdminItem) =>
    setDraft({
      id: item.id,
      title: item.title,
      body: item.body,
      level: item.level,
      plans: item.plans.join(', '),
      tenantIds: item.tenantIds.join('\n'),
      permission: item.permission ?? '',
      linkUrl: item.linkUrl ?? '',
      linkLabel: item.linkLabel ?? '',
      startsAt: toLocalInput(item.startsAt),
      endsAt: toLocalInput(item.endsAt),
      dismissible: item.dismissible,
    });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Announcements"
        description="Shown at the top of the app to the members they target, inside their time window."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Announcements' }]}
        actions={
          <Button onClick={() => setDraft(EMPTY)}>
            <Plus className="size-4" aria-hidden="true" />
            New announcement
          </Button>
        }
      />

      <QueryState isPending={items.isPending} error={items.error}>
        {!items.data?.length ? (
          <EmptyState icon={Megaphone} title="No announcements" description="Use them for releases, planned maintenance and policy changes." />
        ) : (
          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Announcement</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead>Audience</TableHead>
                  <TableHead>Window</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.data.map((item) => {
                  const state = stateOf(item);
                  return (
                    <TableRow key={item.id}>
                      <TableCell className="max-w-md">
                        <p className="font-medium">
                          {item.title} <Badge variant={item.level === 'critical' ? 'destructive' : item.level === 'warning' ? 'warning' : 'info'}>{item.level}</Badge>
                        </p>
                        <p className="text-xs text-muted-foreground">{item.body}</p>
                      </TableCell>
                      <TableCell>
                        <Badge variant={state.variant}>{state.label}</Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {item.plans.length ? `Plans ${item.plans.join(', ')}` : 'All plans'}
                        {item.tenantIds.length ? ` · ${item.tenantIds.length} workspace(s)` : ''}
                        {item.permission ? ` · needs ${item.permission}` : ''}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {formatWhen(item.startsAt)} → {item.endsAt ? formatWhen(item.endsAt) : 'open-ended'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <Button size="sm" variant="outline" onClick={() => edit(item)}>
                          Edit
                        </Button>
                        {state.label !== 'ended' ? (
                          <ConfirmDialog
                            trigger={
                              <Button size="sm" variant="ghost">
                                End now
                              </Button>
                            }
                            title="End this announcement?"
                            description="It disappears for everyone straight away. It stays in this list."
                            confirmLabel="End announcement"
                            onConfirm={() => end.mutateAsync(item.id).then(() => undefined)}
                          />
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </QueryState>

      <Dialog open={Boolean(draft)} onOpenChange={(value) => (value ? null : setDraft(null))}>
        <DialogContent className="max-w-lg">
          {draft ? (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                save.mutate(draft);
              }}
            >
              <DialogHeader>
                <DialogTitle>{draft.id ? 'Edit announcement' : 'New announcement'}</DialogTitle>
                <DialogDescription>Leave the audience fields empty to reach every member of every workspace.</DialogDescription>
              </DialogHeader>
              <div className="space-y-1.5">
                <Label htmlFor="ann-title">Title</Label>
                <Input id="ann-title" value={draft.title} maxLength={120} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ann-body">Message</Label>
                <Textarea id="ann-body" rows={3} value={draft.body} maxLength={2000} onChange={(event) => setDraft({ ...draft, body: event.target.value })} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Level</Label>
                  <Select value={draft.level} onValueChange={(value) => setDraft({ ...draft, level: value as Level })}>
                    <SelectTrigger aria-label="Level">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="info">Info</SelectItem>
                      <SelectItem value="warning">Warning</SelectItem>
                      <SelectItem value="critical">Critical</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-end gap-2 pb-2">
                  <Switch id="ann-dismissible" checked={draft.dismissible} onCheckedChange={(dismissible) => setDraft({ ...draft, dismissible })} />
                  <Label htmlFor="ann-dismissible">Members can close it</Label>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ann-starts">Starts</Label>
                  <Input id="ann-starts" type="datetime-local" value={draft.startsAt} onChange={(event) => setDraft({ ...draft, startsAt: event.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ann-ends">Ends (optional)</Label>
                  <Input id="ann-ends" type="datetime-local" value={draft.endsAt} onChange={(event) => setDraft({ ...draft, endsAt: event.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ann-plans">Plans</Label>
                  <Input id="ann-plans" value={draft.plans} placeholder="GROWTH, PRO" onChange={(event) => setDraft({ ...draft, plans: event.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ann-permission">Permission</Label>
                  <Input id="ann-permission" value={draft.permission} placeholder="billing:manage" onChange={(event) => setDraft({ ...draft, permission: event.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ann-link">Link URL</Label>
                  <Input id="ann-link" type="url" value={draft.linkUrl} onChange={(event) => setDraft({ ...draft, linkUrl: event.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ann-link-label">Link text</Label>
                  <Input id="ann-link-label" value={draft.linkLabel} maxLength={40} onChange={(event) => setDraft({ ...draft, linkLabel: event.target.value })} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ann-tenants">Workspace ids (optional)</Label>
                <Textarea id="ann-tenants" rows={2} className="font-mono text-xs" value={draft.tenantIds} onChange={(event) => setDraft({ ...draft, tenantIds: event.target.value })} />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDraft(null)}>
                  Cancel
                </Button>
                <Button type="submit" loading={save.isPending} disabled={!draft.title.trim() || !draft.body.trim()}>
                  {draft.id ? 'Save' : 'Publish'}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
