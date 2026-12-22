'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Circle, Sparkles, X } from 'lucide-react';
import Link from 'next/link';
import { toast } from 'sonner';

import type { OnboardingState } from '@talentflow/types';

import { useOnboardingState } from '@/components/onboarding/onboarding-wizard';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

/**
 * Dashboard card: what is left to set up, computed by the API from real rows.
 * It hides itself once everything is done or the user dismisses it; the
 * sample-data notice stays while sample rows exist so they are never forgotten.
 */
export function GettingStarted() {
  const { has } = useSession();
  const queryClient = useQueryClient();
  const state = useOnboardingState(has('tenant:read'));
  const canEdit = has('tenant:update');

  const setCache = (next: OnboardingState) => queryClient.setQueryData(queryKeys.onboarding.state, next);

  const dismiss = useMutation({
    mutationFn: () => api.patch<OnboardingState>('/onboarding/checklist', { dismissed: true }),
    onSuccess: setCache,
  });

  const removeSample = useMutation({
    mutationFn: () => api.delete<OnboardingState>('/onboarding/sample-data'),
    onSuccess: (next) => {
      setCache(next);
      void queryClient.invalidateQueries();
      toast.success('Sample data removed');
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Could not remove sample data'),
  });

  if (!state.data) return null;
  const { checklist, sampleData, showWizard } = state.data;
  const allDone = checklist.completed === checklist.total;
  const showChecklist = !checklist.dismissedAt && !allDone;

  if (!showChecklist && !sampleData.loadedAt) return null;

  return (
    <div className="space-y-3" data-testid="getting-started">
      {sampleData.loadedAt ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
          <p className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" aria-hidden="true" />
            This workspace has sample data
            {sampleData.counts
              ? ` (${sampleData.counts.candidates} candidates, ${sampleData.counts.jobs} jobs, ${sampleData.counts.clients} clients)`
              : ''}
            . It is tagged “sample-data”.
          </p>
          {canEdit ? (
            <ConfirmDialog
              title="Remove the sample data?"
              description="Deletes exactly the records the sample load created. Anything you added stays."
              confirmLabel="Remove sample data"
              destructive
              onConfirm={async () => {
                await removeSample.mutateAsync();
              }}
              trigger={
                <Button size="sm" variant="outline" disabled={removeSample.isPending}>
                  Remove sample data
                </Button>
              }
            />
          ) : null}
        </div>
      ) : null}

      {showChecklist ? (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
            <div className="space-y-1">
              <CardTitle>Get started</CardTitle>
              <CardDescription>
                {checklist.completed} of {checklist.total} done
                {showWizard && canEdit ? (
                  <>
                    {' · '}
                    <Link href="/onboarding" className="font-medium text-primary hover:underline">
                      Resume setup
                    </Link>
                  </>
                ) : null}
              </CardDescription>
            </div>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Hide the getting-started checklist"
              onClick={() => dismiss.mutate()}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            <div
              className="h-1.5 overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-label="Setup progress"
              aria-valuemin={0}
              aria-valuemax={checklist.total}
              aria-valuenow={checklist.completed}
            >
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${(checklist.completed / checklist.total) * 100}%` }}
              />
            </div>
            <ul className="grid gap-2 sm:grid-cols-2">
              {checklist.items.map((item) => (
                <li key={item.key}>
                  <Link
                    href={item.href}
                    className="flex items-start gap-2.5 rounded-md p-2 hover:bg-muted/60"
                    data-done={item.done}
                  >
                    {item.done ? (
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" />
                    ) : (
                      <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="To do" />
                    )}
                    <span>
                      <span className={item.done ? 'text-sm text-muted-foreground line-through' : 'text-sm font-medium'}>
                        {item.label}
                      </span>
                      <span className="block text-xs text-muted-foreground">{item.description}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
