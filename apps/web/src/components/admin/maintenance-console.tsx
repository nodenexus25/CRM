'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import type { MaintenanceMode, MaintenanceState } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

import { formatWhen, QueryState } from './console-ui';

const MODES: Array<{ value: MaintenanceMode; label: string; description: string }> = [
  { value: 'off', label: 'Off', description: 'Everything works normally.' },
  { value: 'read_only', label: 'Read-only', description: 'Members can view everything; every change answers 503 until you switch back.' },
  { value: 'full', label: 'Full', description: 'The app shows a maintenance screen. Sign-in, webhooks and health checks keep working.' },
];

/** Platform maintenance mode. Platform staff sessions are never blocked by it. */
export function MaintenanceConsole() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: queryKeys.admin.maintenance, queryFn: () => api.get<MaintenanceState>('/admin/maintenance') });
  const [mode, setMode] = useState<MaintenanceMode>('off');
  const [message, setMessage] = useState('');
  const [until, setUntil] = useState('');

  useEffect(() => {
    if (!state.data) return;
    setMode(state.data.mode);
    setMessage(state.data.message);
    setUntil(state.data.until ? new Date(new Date(state.data.until).getTime() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '');
  }, [state.data]);

  const save = useMutation({
    mutationFn: () => api.put<MaintenanceState>('/admin/maintenance', { mode, message, until: until ? new Date(until).toISOString() : null }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.admin.maintenance, data);
      void queryClient.invalidateQueries({ queryKey: queryKeys.platform.status });
      toast.success(data.mode === 'off' ? 'Maintenance is off' : `Maintenance: ${data.mode.replace('_', '-')}`);
    },
    onError: (error) => toast.error(describeApiError(error, 'Could not change maintenance mode')),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Maintenance"
        description="Every API server picks a change up within a few seconds. A window with an end time switches itself off."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Maintenance' }]}
      />
      <QueryState isPending={state.isPending} error={state.error}>
        <Card>
          <CardContent className="space-y-4 p-5">
            {state.data && state.data.mode !== 'off' ? (
              <Alert variant="destructive">
                <AlertDescription>
                  Maintenance is <strong>{state.data.mode.replace('_', '-')}</strong>
                  {state.data.updatedAt ? ` since ${formatWhen(state.data.updatedAt)}` : ''}.
                </AlertDescription>
              </Alert>
            ) : null}
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Mode</legend>
              {MODES.map((option) => (
                <label key={option.value} className="flex cursor-pointer items-start gap-3 rounded-md border p-3 has-[:checked]:border-primary">
                  <input type="radio" name="maintenance-mode" value={option.value} checked={mode === option.value} onChange={() => setMode(option.value)} className="mt-1 accent-primary" />
                  <span>
                    <span className="block text-sm font-medium">{option.label}</span>
                    <span className="block text-xs text-muted-foreground">{option.description}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <div className="space-y-1.5">
              <Label htmlFor="maintenance-message">Message to members (optional)</Label>
              <Textarea id="maintenance-message" rows={2} maxLength={500} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="We're upgrading the database. Back by 02:30 IST." />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="maintenance-until">Expected end (optional)</Label>
              <Input id="maintenance-until" type="datetime-local" className="max-w-xs" value={until} onChange={(event) => setUntil(event.target.value)} />
            </div>
            <Button onClick={() => save.mutate()} loading={save.isPending} variant={mode === 'off' ? 'default' : 'destructive'}>
              {mode === 'off' ? 'Switch maintenance off' : `Start ${mode.replace('_', '-')} maintenance`}
            </Button>
          </CardContent>
        </Card>
      </QueryState>
    </div>
  );
}
