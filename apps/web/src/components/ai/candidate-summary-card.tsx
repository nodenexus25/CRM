'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, RefreshCw, Sparkles } from 'lucide-react';
import { toast } from 'sonner';

import type { AiStatusView, CandidateSummaryView } from '@talentflow/types';

import { AiProvenanceBadge, aiNoticeText } from '@/components/ai/ai-provenance';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

/**
 * AI summary on the candidate overview (Phase 6 / Module 2). Written on
 * request and kept; says when the profile has changed since.
 */
export function CandidateSummaryCard({ candidateId }: { candidateId: string }) {
  const queryClient = useQueryClient();
  const key = queryKeys.ai.candidateSummary(candidateId);

  const status = useQuery({ queryKey: queryKeys.ai.status, queryFn: () => api.get<AiStatusView>('/ai/status') });
  const summary = useQuery({
    queryKey: key,
    queryFn: () => api.get<CandidateSummaryView | null>(`/candidates/${candidateId}/ai-summary`),
    enabled: status.data?.enabled === true,
  });

  const write = useMutation({
    mutationFn: () => api.post<CandidateSummaryView>(`/candidates/${candidateId}/ai-summary`, {}),
    onSuccess: (view) => {
      queryClient.setQueryData(key, view);
      void queryClient.invalidateQueries({ queryKey: queryKeys.ai.status });
      const notice = aiNoticeText(view.provenance);
      if (notice) toast.message(notice);
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  if (!status.data?.enabled) return null;
  const view = summary.data ?? null;
  const cost = status.data.costs.candidate_summary;
  const paid = status.data.provider !== 'heuristic';

  return (
    <Card data-testid="candidate-ai-summary">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <Sparkles className="h-4 w-4 text-primary" aria-hidden /> AI summary
          </CardTitle>
          <CardDescription>
            {view
              ? `Written ${new Date(view.createdAt).toLocaleDateString()}${view.createdBy ? ` by ${view.createdBy.name}` : ''}. Check it against the profile before sharing.`
              : 'A short read of this profile: headline, strengths and what to confirm on a call.'}
          </CardDescription>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {view ? <AiProvenanceBadge provenance={view.provenance} /> : null}
          <Button size="sm" variant={view ? 'outline' : 'default'} onClick={() => write.mutate()} disabled={write.isPending || summary.isLoading}>
            {view ? <RefreshCw className="h-4 w-4" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
            {write.isPending ? 'Writing…' : view ? 'Regenerate' : 'Summarise'}
            {paid && cost > 0 ? <span className="text-xs opacity-70">· {cost} credits</span> : null}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {summary.isLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : summary.isError ? (
          <p className="text-sm text-destructive">{describeApiError(summary.error)}</p>
        ) : view ? (
          <div className="space-y-3 text-sm">
            {view.stale ? (
              <p className="flex items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100" role="status">
                <AlertCircle className="h-3.5 w-3.5" aria-hidden /> The profile has changed since this was written. Regenerate to update it.
              </p>
            ) : null}
            <p className="font-medium" data-testid="ai-summary-headline">{view.content.headline}</p>
            <p className="text-muted-foreground">{view.content.summary}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <SummaryList title="Strengths" items={view.content.strengths} empty="None noted." />
              <SummaryList title="To confirm" items={view.content.considerations} empty="Nothing stood out." />
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No summary yet.</p>
        )}
      </CardContent>
    </Card>
  );
}

function SummaryList({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return (
    <div>
      <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
      {items.length ? (
        <ul className="list-disc space-y-0.5 pl-4" aria-label={title}>
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">{empty}</p>
      )}
    </div>
  );
}
