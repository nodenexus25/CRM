'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import {
  COMMISSION_ROLE_LABELS,
  commissionRoleSchema,
  type CommissionRole,
  type CommissionSplitSet,
  type Paginated,
  type ReplaceCommissionSplitsRequest,
  type UserListItem,
} from '@talentflow/types';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

interface DraftSplit {
  key: string;
  userId: string;
  role: CommissionRole;
  percentage: string;
}

let draftCounter = 0;
function draftKey(): string {
  draftCounter += 1;
  return `split-${draftCounter}`;
}

/**
 * Who shares the credit for a placement, and in what proportion. Splits may
 * add up to less than 100% (house share) but never more. Hidden entirely from
 * callers without `commission:read`; read-only without `commission:manage`.
 */
export function CommissionSplitEditor({ placementId }: { placementId: string }) {
  const { has } = useSession();
  const queryClient = useQueryClient();
  const canRead = has('commission:read');
  const canManage = has('commission:manage');

  const splits = useQuery({
    queryKey: queryKeys.placements.commissions(placementId),
    queryFn: () => api.get<CommissionSplitSet>(`/placements/${placementId}/commissions`),
    enabled: canRead,
  });

  const users = useQuery({
    queryKey: queryKeys.users.list({ pageSize: 100, status: 'ACTIVE' }),
    queryFn: () =>
      api.get<Paginated<UserListItem>>('/users', { query: { pageSize: 100, status: 'ACTIVE' } }),
    enabled: canManage,
    staleTime: 60_000,
  });

  const [draft, setDraft] = useState<DraftSplit[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!splits.data) return;
    setDraft(
      splits.data.splits.map((split) => ({
        key: draftKey(),
        userId: split.user.id,
        role: split.role,
        percentage: String(split.percentage),
      })),
    );
    setError(null);
  }, [splits.data]);

  const save = useMutation({
    mutationFn: (body: ReplaceCommissionSplitsRequest) =>
      api.put<CommissionSplitSet>(`/placements/${placementId}/commissions`, body),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.placements.commissions(placementId), data);
      toast.success('Commission splits saved');
    },
    onError: (failure: unknown) => setError(describeApiError(failure)),
  });

  if (!canRead) return null;

  const total = draft.reduce((sum, split) => sum + (Number(split.percentage) || 0), 0);
  const over = total > 100.0001;
  const userOptions = users.data?.items ?? [];

  function update(key: string, patch: Partial<DraftSplit>) {
    setDraft((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function submit() {
    const incomplete = draft.some((row) => !row.userId || !(Number(row.percentage) > 0));
    if (incomplete) {
      setError('Every split needs a person and a percentage above zero.');
      return;
    }
    setError(null);
    save.mutate({
      splits: draft.map((row) => ({
        userId: row.userId,
        role: row.role,
        percentage: Number(row.percentage),
      })),
    });
  }

  return (
    <section aria-labelledby={`commission-${placementId}`} className="space-y-3">
      <Separator />
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 id={`commission-${placementId}`} className="text-sm font-semibold">
            Commission splits
          </h3>
          <p className="text-xs text-muted-foreground">
            Credit for this placement&apos;s fee and margin. Totals may be under 100%.
          </p>
        </div>
        <span
          className={over ? 'text-xs font-medium text-destructive' : 'text-xs text-muted-foreground'}
          aria-live="polite"
        >
          {Math.round(total * 100) / 100}% allocated
        </span>
      </div>

      {splits.isPending ? (
        <p className="text-xs text-muted-foreground">Loading splits…</p>
      ) : draft.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No splits yet. The placement recruiter is credited in full.
        </p>
      ) : (
        <ul className="space-y-2">
          {draft.map((row, index) => {
            const name =
              userOptions.find((user) => user.id === row.userId)?.fullName ??
              splits.data?.splits.find((split) => split.user.id === row.userId)?.user.fullName ??
              'Unknown user';
            return (
              <li key={row.key} className="grid items-end gap-2 sm:grid-cols-[1fr_11rem_6rem_auto]">
                <div className="space-y-1">
                  <Label htmlFor={`${row.key}-user`} className={index === 0 ? '' : 'sr-only'}>
                    Person
                  </Label>
                  {canManage ? (
                    <Select value={row.userId} onValueChange={(value) => update(row.key, { userId: value })}>
                      <SelectTrigger id={`${row.key}-user`} aria-label="Person">
                        <SelectValue placeholder="Pick a person" />
                      </SelectTrigger>
                      <SelectContent>
                        {userOptions.map((user) => (
                          <SelectItem key={user.id} value={user.id}>
                            {user.fullName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <p id={`${row.key}-user`} className="text-sm">
                      {name}
                    </p>
                  )}
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${row.key}-role`} className={index === 0 ? '' : 'sr-only'}>
                    Role
                  </Label>
                  {canManage ? (
                    <Select
                      value={row.role}
                      onValueChange={(value) => update(row.key, { role: value as CommissionRole })}
                    >
                      <SelectTrigger id={`${row.key}-role`} aria-label="Role">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {commissionRoleSchema.options.map((role) => (
                          <SelectItem key={role} value={role}>
                            {COMMISSION_ROLE_LABELS[role]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <p id={`${row.key}-role`} className="text-sm">
                      {COMMISSION_ROLE_LABELS[row.role]}
                    </p>
                  )}
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${row.key}-pct`} className={index === 0 ? '' : 'sr-only'}>
                    Share %
                  </Label>
                  <Input
                    id={`${row.key}-pct`}
                    type="number"
                    min={0.01}
                    max={100}
                    step="0.01"
                    inputMode="decimal"
                    value={row.percentage}
                    readOnly={!canManage}
                    onChange={(event) => update(row.key, { percentage: event.target.value })}
                  />
                </div>
                {canManage ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove split for ${name}`}
                    onClick={() => setDraft((rows) => rows.filter((item) => item.key !== row.key))}
                  >
                    <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {canManage ? (
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={draft.length >= 20}
            onClick={() =>
              setDraft((rows) => [
                ...rows,
                { key: draftKey(), userId: '', role: 'RECRUITER', percentage: String(Math.max(0, 100 - total)) },
              ])
            }
          >
            <Plus className="size-4" aria-hidden="true" />
            Add split
          </Button>
          <Button type="button" size="sm" onClick={submit} loading={save.isPending} disabled={over}>
            Save splits
          </Button>
        </div>
      ) : null}
    </section>
  );
}
