'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  API_SCOPE_LABELS,
  API_SCOPES,
  type ApiKeyView,
  type ApiScope,
  type CreateApiKeyRequest,
  type CreatedApiKey,
} from '@talentflow/types';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const STATUS_VARIANT = { active: 'success', expired: 'warning', revoked: 'muted' } as const;
const EXPIRY_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'Never' },
] as const;

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
}

/** Personal API keys (Phase 6 / Module 4). */
export function ApiKeysCard() {
  const { has } = useSession();
  const isAdmin = has('tenant:manage_settings');
  const [showAll, setShowAll] = useState(false);
  const queryClient = useQueryClient();
  const keys = useQuery({
    queryKey: queryKeys.openApi.keys(showAll),
    queryFn: () => api.get<ApiKeyView[]>('/api-keys', { query: { all: showAll ? 'true' : undefined } }),
  });

  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiScope[]>(['candidates:read', 'jobs:read']);
  const [expiry, setExpiry] = useState<string>('90');
  const [created, setCreated] = useState<CreatedApiKey | null>(null);

  const create = useMutation({
    mutationFn: (input: CreateApiKeyRequest) => api.post<CreatedApiKey>('/api-keys', input),
    onSuccess: (result) => {
      setCreated(result);
      void queryClient.invalidateQueries({ queryKey: queryKeys.openApi.all });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api.delete<ApiKeyView>(`/api-keys/${id}`),
    onSuccess: () => {
      toast.success('Key revoked');
      void queryClient.invalidateQueries({ queryKey: queryKeys.openApi.all });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const reset = () => {
    setOpen(false);
    setCreated(null);
    setName('');
    setScopes(['candidates:read', 'jobs:read']);
    setExpiry('90');
  };

  const toggleScope = (scope: ApiScope, checked: boolean) =>
    setScopes((current) => (checked ? [...new Set([...current, scope])] : current.filter((entry) => entry !== scope)));

  const submit = () =>
    create.mutate({
      name: name.trim(),
      scopes,
      expiresInDays: expiry === 'never' ? null : (Number(expiry) as 30 | 90 | 365),
    });

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2 text-base">
            <KeyRound className="h-4 w-4 text-primary" aria-hidden /> API keys
          </CardTitle>
          <CardDescription>
            A key acts as you, limited to the scopes you pick. It can never do more than your role allows, and stops
            working if your access changes.
          </CardDescription>
        </div>
        <Button size="sm" onClick={() => setOpen(true)}>
          <Plus className="mr-1 h-4 w-4" aria-hidden /> New key
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {isAdmin ? (
          <div className="flex items-center gap-2 text-sm">
            <Switch id="all-keys" checked={showAll} onCheckedChange={setShowAll} />
            <Label htmlFor="all-keys">Show everyone’s keys</Label>
          </div>
        ) : null}

        {keys.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : keys.data && keys.data.length > 0 ? (
          <ul className="divide-y rounded-md border" data-testid="api-key-list">
            {keys.data.map((key) => (
              <li key={key.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm" data-testid={`api-key-${key.id}`}>
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{key.name}</span>
                    <Badge variant={STATUS_VARIANT[key.status]}>{key.status}</Badge>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    <code>{key.prefix}…</code> · {key.scopes.join(', ')}
                    {showAll ? ` · ${key.owner.fullName}` : ''}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Created {formatDate(key.createdAt)} · Last used {formatDate(key.lastUsedAt)}
                    {key.expiresAt ? ` · Expires ${formatDate(key.expiresAt)}` : ' · No expiry'}
                  </div>
                </div>
                {key.status === 'active' ? (
                  <ConfirmDialog
                    trigger={
                      <Button variant="outline" size="sm">
                        Revoke
                      </Button>
                    }
                    title={`Revoke “${key.name}”?`}
                    description="Anything using this key stops working at once. This cannot be undone."
                    confirmLabel="Revoke key"
                    destructive
                    onConfirm={() => revoke.mutateAsync(key.id).then(() => undefined)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No keys yet.</p>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : reset())}>
        <DialogContent>
          {created ? (
            <>
              <DialogHeader>
                <DialogTitle>Copy your new key</DialogTitle>
                <DialogDescription>This is the only time it is shown. Store it somewhere safe, like a secrets manager.</DialogDescription>
              </DialogHeader>
              <div className="flex items-center gap-2">
                <Input readOnly value={created.secret} className="font-mono text-xs" data-testid="api-key-secret" />
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Copy key"
                  onClick={() => void navigator.clipboard?.writeText(created.secret).then(() => toast.success('Copied'))}
                >
                  <Copy className="h-4 w-4" aria-hidden />
                </Button>
              </div>
              <DialogFooter>
                <Button onClick={reset}>Done</Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>New API key</DialogTitle>
                <DialogDescription>Give it a name you will recognise, and only the scopes the integration needs.</DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="key-name">Name</Label>
                  <Input id="key-name" value={name} maxLength={80} placeholder="e.g. Zapier" onChange={(event) => setName(event.target.value)} />
                </div>
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">Scopes</legend>
                  {API_SCOPES.map((scope) => (
                    <label key={scope} className="flex items-start gap-2 text-sm">
                      <Checkbox
                        checked={scopes.includes(scope)}
                        onCheckedChange={(checked) => toggleScope(scope, checked === true)}
                        aria-label={API_SCOPE_LABELS[scope].label}
                      />
                      <span>
                        <span className="font-medium">{API_SCOPE_LABELS[scope].label}</span>
                        <span className="block text-xs text-muted-foreground">{API_SCOPE_LABELS[scope].description}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                <div className="space-y-1.5">
                  <Label>Expires after</Label>
                  <Select value={expiry} onValueChange={setExpiry}>
                    <SelectTrigger aria-label="Expires after">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EXPIRY_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={reset}>
                  Cancel
                </Button>
                <Button onClick={submit} disabled={!name.trim() || scopes.length === 0 || create.isPending}>
                  Create key
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
