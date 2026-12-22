'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import {
  GOAL_PERIOD_LABELS,
  GOAL_PERIODS,
  type GoalBulkResult,
  type GoalItem,
  type GoalMetricOption,
  type GoalPeriod,
  type Paginated,
  type RoleListItem,
  type TeamListItem,
  type UserListItem,
} from '@talentflow/types';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

/** Money targets are typed in major units and stored in minor units (cents). */
function toStored(value: string, unit: GoalMetricOption['unit'] | GoalItem['unit']): number {
  const number = Number(value);
  return unit === 'money' ? Math.round(number * 100) : number;
}

function fromStored(value: number, unit: GoalItem['unit']): string {
  return String(unit === 'money' ? value / 100 : value);
}

export function GoalDialog({
  mode,
  period: initialPeriod,
  date,
  onClose,
  onSaved,
}: {
  mode: 'single' | 'bulk';
  period: GoalPeriod;
  date: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [metricId, setMetricId] = useState('');
  const [period, setPeriod] = useState<GoalPeriod>(initialPeriod);
  const [target, setTarget] = useState('');
  const [assigneeType, setAssigneeType] = useState<'user' | 'team'>('user');
  const [assigneeId, setAssigneeId] = useState('');
  const [bulkBy, setBulkBy] = useState<'role' | 'team'>('role');
  const [bulkId, setBulkId] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const metrics = useQuery({ queryKey: queryKeys.goals.metrics, queryFn: () => api.get<GoalMetricOption[]>('/goals/metrics') });
  const users = useQuery({
    queryKey: queryKeys.users.list({ pageSize: 100, status: 'ACTIVE' }),
    queryFn: () => api.get<Paginated<UserListItem>>('/users', { query: { pageSize: 100, status: 'ACTIVE' } }),
  });
  const teams = useQuery({ queryKey: queryKeys.teams.list, queryFn: () => api.get<TeamListItem[]>('/teams') });
  const roles = useQuery({
    queryKey: queryKeys.roles.list({ pageSize: 100 }),
    queryFn: () => api.get<Paginated<RoleListItem>>('/roles', { query: { pageSize: 100 } }),
    enabled: mode === 'bulk',
  });

  const metric = metrics.data?.find((option) => option.id === metricId);

  const save = useMutation({
    mutationFn: async () => {
      const base = { metricId, period, date, target: toStored(target, metric?.unit ?? 'count') };
      if (mode === 'single') {
        await api.post('/goals', { ...base, ...(assigneeType === 'user' ? { userId: assigneeId } : { teamId: assigneeId }) });
        return null;
      }
      return api.post<GoalBulkResult>('/goals/bulk', { ...base, ...(bulkBy === 'role' ? { roleId: bulkId } : { teamId: bulkId }), overwrite });
    },
    onSuccess: (result) => {
      if (result) {
        toast.success(`${result.created} goal${result.created === 1 ? '' : 's'} set${result.updated ? `, ${result.updated} updated` : ''}${result.skipped ? `, ${result.skipped} left as they were` : ''}`);
      } else toast.success('Goal set');
      onSaved();
    },
    onError: (failure: unknown) => setError(describeApiError(failure)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!metricId) return setError('Pick a metric.');
    const value = Number(target);
    if (!Number.isFinite(value) || value <= 0) return setError('Enter a target above zero.');
    if (mode === 'single' && !assigneeId) return setError(`Pick a ${assigneeType === 'user' ? 'person' : 'team'}.`);
    if (mode === 'bulk' && !bulkId) return setError(`Pick a ${bulkBy}.`);
    setError(null);
    save.mutate();
  }

  const teamGoalsAllowed = metric ? metric.teamGoals : true;

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-lg">
        <form noValidate onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{mode === 'single' ? 'New goal' : 'Assign goals in bulk'}</DialogTitle>
            <DialogDescription>
              {mode === 'single'
                ? 'A target for one person or one team, for the period containing the selected day.'
                : 'Everyone in the role or team gets their own goal with the same target.'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="goal-metric">Metric</Label>
            <Select value={metricId} onValueChange={setMetricId}>
              <SelectTrigger id="goal-metric">
                <SelectValue placeholder={metrics.isPending ? 'Loading…' : 'Pick a metric'} />
              </SelectTrigger>
              <SelectContent>
                {(metrics.data ?? []).map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                    <span className="ml-2 text-xs text-muted-foreground">{option.group}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="goal-period">Period</Label>
              <Select value={period} onValueChange={(value) => setPeriod(value as GoalPeriod)}>
                <SelectTrigger id="goal-period">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GOAL_PERIODS.map((key) => (
                    <SelectItem key={key} value={key}>
                      {GOAL_PERIOD_LABELS[key]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="goal-target">Target{metric?.unit === 'money' ? ' (amount)' : ''}</Label>
              <Input
                id="goal-target"
                type="number"
                min={0}
                step={metric?.unit === 'money' ? '0.01' : '1'}
                inputMode="decimal"
                value={target}
                onChange={(event) => setTarget(event.target.value)}
              />
            </div>
          </div>

          {mode === 'single' ? (
            <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
              <div className="space-y-1.5">
                <Label htmlFor="goal-assignee-type">For</Label>
                <Select
                  value={assigneeType}
                  onValueChange={(value) => {
                    setAssigneeType(value as 'user' | 'team');
                    setAssigneeId('');
                  }}
                >
                  <SelectTrigger id="goal-assignee-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="user">A person</SelectItem>
                    <SelectItem value="team" disabled={!teamGoalsAllowed}>
                      A team
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="goal-assignee">{assigneeType === 'user' ? 'Person' : 'Team'}</Label>
                <Select value={assigneeId} onValueChange={setAssigneeId}>
                  <SelectTrigger id="goal-assignee">
                    <SelectValue placeholder={assigneeType === 'user' ? 'Pick a person' : 'Pick a team'} />
                  </SelectTrigger>
                  <SelectContent>
                    {assigneeType === 'user'
                      ? (users.data?.items ?? []).map((user) => (
                          <SelectItem key={user.id} value={user.id}>
                            {user.fullName}
                          </SelectItem>
                        ))
                      : (teams.data ?? []).map((team) => (
                          <SelectItem key={team.id} value={team.id}>
                            {team.name}
                          </SelectItem>
                        ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
                <div className="space-y-1.5">
                  <Label htmlFor="goal-bulk-by">Everyone in</Label>
                  <Select
                    value={bulkBy}
                    onValueChange={(value) => {
                      setBulkBy(value as 'role' | 'team');
                      setBulkId('');
                    }}
                  >
                    <SelectTrigger id="goal-bulk-by">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="role">A role</SelectItem>
                      <SelectItem value="team">A team</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="goal-bulk-id">{bulkBy === 'role' ? 'Role' : 'Team'}</Label>
                  <Select value={bulkId} onValueChange={setBulkId}>
                    <SelectTrigger id="goal-bulk-id">
                      <SelectValue placeholder={bulkBy === 'role' ? 'Pick a role' : 'Pick a team'} />
                    </SelectTrigger>
                    <SelectContent>
                      {bulkBy === 'role'
                        ? (roles.data?.items ?? []).map((role) => (
                            <SelectItem key={role.id} value={role.id}>
                              {role.name}
                            </SelectItem>
                          ))
                        : (teams.data ?? []).map((team) => (
                            <SelectItem key={team.id} value={team.id}>
                              {team.name}
                            </SelectItem>
                          ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Switch id="goal-overwrite" checked={overwrite} onCheckedChange={setOverwrite} />
                <Label htmlFor="goal-overwrite" className="text-sm font-normal">
                  Replace the target where someone already has this goal
                </Label>
              </div>
            </>
          )}

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {mode === 'single' ? 'Set goal' : 'Assign goals'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function GoalTargetDialog({
  goal,
  currency,
  onClose,
  onSaved,
}: {
  goal: GoalItem;
  currency: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [target, setTarget] = useState(fromStored(goal.target, goal.unit));
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api.patch<GoalItem>(`/goals/${goal.id}`, { target: toStored(target, goal.unit) }),
    onSuccess: () => {
      toast.success('Target updated');
      onSaved();
    },
    onError: (failure: unknown) => setError(describeApiError(failure)),
  });

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-sm">
        <form
          noValidate
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const value = Number(target);
            if (!Number.isFinite(value) || value <= 0) return setError('Enter a target above zero.');
            save.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>Change target</DialogTitle>
            <DialogDescription>
              {goal.assignee.name} — {goal.metricLabel}, {goal.periodLabel}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="goal-edit-target">Target{goal.unit === 'money' ? ` (${currency})` : ''}</Label>
            <Input
              id="goal-edit-target"
              type="number"
              min={0}
              step={goal.unit === 'money' ? '0.01' : '1'}
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              aria-invalid={Boolean(error)}
            />
          </div>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              Save target
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
