'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Flag, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { FeatureFlagInput, FeatureFlagItem } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

import { formatWhen, QueryState } from './console-ui';

const EMPTY: FeatureFlagInput = { key: '', description: '', enabled: false, rolloutPercent: 0, plans: [], tenantAllow: [], tenantDeny: [] };

const toList = (value: string) =>
  value
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * Gradual rollouts: a flag is on for a workspace when it is allow-listed, or
 * when the flag is enabled, the plan matches and the workspace's stable bucket
 * is under the rollout percentage. Deny always wins.
 */
export function FeatureFlags() {
  const queryClient = useQueryClient();
  const flags = useQuery({ queryKey: queryKeys.admin.flags, queryFn: () => api.get<FeatureFlagItem[]>('/admin/flags') });
  const [editing, setEditing] = useState<{ mode: 'create' | 'edit'; value: FeatureFlagInput } | null>(null);
  const [lists, setLists] = useState({ plans: '', allow: '', deny: '' });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.admin.flags });

  const save = useMutation({
    mutationFn: (input: FeatureFlagInput & { mode: 'create' | 'edit' }) => {
      const { mode, key, ...rest } = input;
      return mode === 'create' ? api.post<FeatureFlagItem>('/admin/flags', { key, ...rest }) : api.patch<FeatureFlagItem>(`/admin/flags/${key}`, rest);
    },
    onSuccess: () => {
      void invalidate();
      setEditing(null);
      toast.success('Flag saved');
    },
    onError: (error) => toast.error(describeApiError(error, 'Could not save the flag')),
  });
  const toggle = useMutation({
    mutationFn: ({ key, enabled }: { key: string; enabled: boolean }) => api.patch<FeatureFlagItem>(`/admin/flags/${key}`, { enabled }),
    onSuccess: () => void invalidate(),
    onError: (error) => toast.error(describeApiError(error, 'Could not change the flag')),
  });
  const remove = useMutation({
    mutationFn: (key: string) => api.delete(`/admin/flags/${key}`),
    onSuccess: () => {
      void invalidate();
      toast.success('Flag deleted');
    },
    onError: (error) => toast.error(describeApiError(error, 'Could not delete the flag')),
  });

  const open = (mode: 'create' | 'edit', value: FeatureFlagInput) => {
    setEditing({ mode, value });
    setLists({ plans: value.plans.join(', '), allow: value.tenantAllow.join('\n'), deny: value.tenantDeny.join('\n') });
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Feature flags"
        description="Switch code on gradually, per plan or per workspace. Plan entitlements still apply on top. Changes reach every server within 30 seconds."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Feature flags' }]}
        actions={
          <Button onClick={() => open('create', EMPTY)}>
            <Plus className="size-4" aria-hidden="true" />
            New flag
          </Button>
        }
      />

      <QueryState isPending={flags.isPending} error={flags.error}>
        {!flags.data?.length ? (
          <EmptyState icon={Flag} title="No feature flags yet" description="Create one to roll a change out to some workspaces first." />
        ) : (
          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Flag</TableHead>
                  <TableHead>On</TableHead>
                  <TableHead className="text-right">Rollout</TableHead>
                  <TableHead>Plans</TableHead>
                  <TableHead className="text-right">Allow / deny</TableHead>
                  <TableHead className="text-right">Workspaces on</TableHead>
                  <TableHead>Updated</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {flags.data.map((flag) => (
                  <TableRow key={flag.key}>
                    <TableCell>
                      <p className="font-mono text-sm font-medium">{flag.key}</p>
                      {flag.description ? <p className="text-xs text-muted-foreground">{flag.description}</p> : null}
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={flag.enabled}
                        aria-label={`Enable ${flag.key}`}
                        onCheckedChange={(enabled) => toggle.mutate({ key: flag.key, enabled })}
                      />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{flag.rolloutPercent}%</TableCell>
                    <TableCell>{flag.plans.length ? flag.plans.map((plan) => <Badge key={plan} variant="muted" className="mr-1">{plan}</Badge>) : 'All'}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {flag.tenantAllow.length} / {flag.tenantDeny.length}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{flag.enabledTenants}</TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{formatWhen(flag.updatedAt)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      <Button size="sm" variant="outline" onClick={() => open('edit', flag)}>
                        Edit
                      </Button>
                      <ConfirmDialog
                        trigger={
                          <Button size="sm" variant="ghost" aria-label={`Delete ${flag.key}`}>
                            <Trash2 className="size-4" aria-hidden="true" />
                          </Button>
                        }
                        title={`Delete ${flag.key}?`}
                        description="It resolves to off for every workspace. Code that checks it falls back to its default."
                        confirmLabel="Delete flag"
                        destructive
                        onConfirm={() => remove.mutateAsync(flag.key).then(() => undefined)}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </QueryState>

      <Dialog open={Boolean(editing)} onOpenChange={(value) => (value ? null : setEditing(null))}>
        <DialogContent className="max-w-lg">
          {editing ? (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                save.mutate({
                  ...editing.value,
                  plans: toList(lists.plans).map((plan) => plan.toUpperCase()),
                  tenantAllow: toList(lists.allow),
                  tenantDeny: toList(lists.deny),
                  mode: editing.mode,
                });
              }}
            >
              <DialogHeader>
                <DialogTitle>{editing.mode === 'create' ? 'New feature flag' : `Edit ${editing.value.key}`}</DialogTitle>
                <DialogDescription>Deny beats allow; allow beats everything else.</DialogDescription>
              </DialogHeader>
              {editing.mode === 'create' ? (
                <div className="space-y-2">
                  <Label htmlFor="flag-key">Key</Label>
                  <Input
                    id="flag-key"
                    value={editing.value.key}
                    onChange={(event) => setEditing({ ...editing, value: { ...editing.value, key: event.target.value.toLowerCase() } })}
                    placeholder="new-pipeline"
                    className="font-mono"
                  />
                </div>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="flag-description">Description</Label>
                <Input id="flag-description" value={editing.value.description} onChange={(event) => setEditing({ ...editing, value: { ...editing.value, description: event.target.value } })} />
              </div>
              <div className="flex items-center gap-3">
                <Switch id="flag-enabled" checked={editing.value.enabled} onCheckedChange={(enabled) => setEditing({ ...editing, value: { ...editing.value, enabled } })} />
                <Label htmlFor="flag-enabled">Enabled</Label>
              </div>
              <div className="space-y-2">
                <Label htmlFor="flag-rollout">Rollout: {editing.value.rolloutPercent}% of matching workspaces</Label>
                <input
                  id="flag-rollout"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={editing.value.rolloutPercent}
                  onChange={(event) => setEditing({ ...editing, value: { ...editing.value, rolloutPercent: Number(event.target.value) } })}
                  className="w-full accent-primary"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="flag-plans">Plans (empty = every plan)</Label>
                <Input id="flag-plans" value={lists.plans} onChange={(event) => setLists({ ...lists, plans: event.target.value })} placeholder="GROWTH, PRO" />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="flag-allow">Always on for (workspace ids)</Label>
                  <Textarea id="flag-allow" rows={3} value={lists.allow} onChange={(event) => setLists({ ...lists, allow: event.target.value })} className="font-mono text-xs" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="flag-deny">Never on for (workspace ids)</Label>
                  <Textarea id="flag-deny" rows={3} value={lists.deny} onChange={(event) => setLists({ ...lists, deny: event.target.value })} className="font-mono text-xs" />
                </div>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button type="submit" loading={save.isPending}>
                  Save flag
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
