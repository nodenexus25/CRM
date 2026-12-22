'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import type { DashboardDetail, Paginated, RoleListItem, TeamListItem } from '@talentflow/types';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

interface ShareDialogProps {
  dashboard: DashboardDetail;
  /** `share` edits who can see it; `defaults` edits whose home it is. */
  mode: 'share' | 'defaults';
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function CheckList({
  items,
  selected,
  onChange,
  idPrefix,
}: {
  items: { id: string; name: string }[];
  selected: string[];
  onChange: (next: string[]) => void;
  idPrefix: string;
}) {
  return (
    <ul className="grid max-h-48 gap-1.5 overflow-auto rounded-md border border-border p-2 sm:grid-cols-2">
      {items.map((item) => {
        const id = `${idPrefix}-${item.id}`;
        const checked = selected.includes(item.id);
        return (
          <li key={item.id} className="flex items-center gap-2">
            <Checkbox
              id={id}
              checked={checked}
              onCheckedChange={() => onChange(checked ? selected.filter((value) => value !== item.id) : [...selected, item.id])}
            />
            <Label htmlFor={id} className="cursor-pointer text-xs font-normal">
              {item.name}
            </Label>
          </li>
        );
      })}
    </ul>
  );
}

/** Share a custom dashboard with roles and teams, or make it a role's home. */
export function ShareDialog({ dashboard, mode, open, onOpenChange }: ShareDialogProps) {
  const queryClient = useQueryClient();
  const [shared, setShared] = useState(false);
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setShared(dashboard.visibility === 'shared');
    setRoleIds(mode === 'share' ? dashboard.publishedToRoles : dashboard.defaultForRoles);
    setTeamIds(dashboard.publishedToTeams);
    setError(null);
  }, [open, dashboard, mode]);

  const roles = useQuery({
    queryKey: queryKeys.roles.list({ page: 1, pageSize: 100 }),
    queryFn: () => api.get<Paginated<RoleListItem>>('/roles', { query: { page: 1, pageSize: 100 } }),
    enabled: open,
    staleTime: 60_000,
  });
  const teams = useQuery({
    queryKey: queryKeys.teams.list,
    queryFn: () => api.get<TeamListItem[]>('/teams'),
    enabled: open && mode === 'share',
    staleTime: 60_000,
  });

  const save = useMutation({
    mutationFn: () =>
      mode === 'share'
        ? api.put<DashboardDetail>(`/dashboards/${encodeURIComponent(dashboard.id)}/publish`, {
            visibility: shared ? 'shared' : 'private',
            roleIds: shared ? roleIds : [],
            teamIds: shared ? teamIds : [],
          })
        : api.put<DashboardDetail>(`/dashboards/${encodeURIComponent(dashboard.id)}/role-defaults`, { roleIds }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboards.all });
      toast.success(mode === 'share' ? 'Sharing updated' : 'Home dashboards updated');
      onOpenChange(false);
    },
    onError: (failure: unknown) => setError(describeApiError(failure)),
  });

  const roleItems = (roles.data?.items ?? []).map((role) => ({ id: role.id, name: role.name }));
  const teamItems = (teams.data ?? []).map((team) => ({ id: team.id, name: team.name }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{mode === 'share' ? 'Share dashboard' : 'Home dashboard for roles'}</DialogTitle>
          <DialogDescription>
            {mode === 'share'
              ? 'People see their own numbers on a shared dashboard: each widget is limited to what their role may report on.'
              : `Members of the selected roles land on “${dashboard.name}” when they open the dashboard.${
                  dashboard.system ? '' : ' The dashboard must be shared with those roles.'
                }`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {mode === 'share' ? (
            <>
              <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                <Label htmlFor="share-toggle">Shared</Label>
                <Switch id="share-toggle" checked={shared} onCheckedChange={setShared} />
              </div>
              {shared ? (
                <>
                  <div className="space-y-1.5">
                    <p className="text-sm font-medium">Roles</p>
                    <CheckList items={roleItems} selected={roleIds} onChange={setRoleIds} idPrefix="share-role" />
                  </div>
                  <div className="space-y-1.5">
                    <p className="text-sm font-medium">Teams</p>
                    {teamItems.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No teams yet.</p>
                    ) : (
                      <CheckList items={teamItems} selected={teamIds} onChange={setTeamIds} idPrefix="share-team" />
                    )}
                  </div>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">Only you and dashboard managers can see it.</p>
              )}
            </>
          ) : (
            <CheckList items={roleItems} selected={roleIds} onChange={setRoleIds} idPrefix="default-role" />
          )}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
