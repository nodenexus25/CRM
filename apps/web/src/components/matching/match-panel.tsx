'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { AddToPipelineResult, MatchResultItem, MatchRunView } from '@talentflow/types';

import { AiProvenanceBadge, aiNoticeText } from '@/components/ai/ai-provenance';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

import { MatchResults } from './match-results';

function ago(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return new Date(iso).toLocaleDateString();
}

interface MatchPanelProps {
  /** `job`: rank candidates for this job. `candidate`: rank jobs for this candidate. */
  mode: 'job' | 'candidate';
  id: string;
}

/** The Matches tab on a job, and the Matching jobs tab on a candidate. */
export function MatchPanel({ mode, id }: MatchPanelProps) {
  const { has } = useSession();
  const canAdd = has('application:create');
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const path = mode === 'job' ? `/matching/jobs/${id}` : `/matching/candidates/${id}`;
  const key = mode === 'job' ? queryKeys.matching.job(id) : queryKeys.matching.candidate(id);

  const latest = useQuery({ queryKey: key, queryFn: () => api.get<MatchRunView | null>(path) });

  const run = useMutation({
    mutationFn: () => api.post<MatchRunView>(path, { limit: 25 }),
    onSuccess: (view) => {
      queryClient.setQueryData(key, view);
      setSelected(new Set());
      void queryClient.invalidateQueries({ queryKey: queryKeys.ai.all });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const add = useMutation({
    mutationFn: (pairs: { jobId: string; candidateIds: string[] }) => api.post<AddToPipelineResult>('/applications', pairs),
    onSuccess: (result) => {
      toast.success(result.added.length === 1 ? 'Added to the pipeline' : `Added ${result.added.length} to the pipeline`);
      setSelected(new Set());
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: queryKeys.applications.all });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const view = latest.data;
  const toggle = (itemId: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });

  const rowAction =
    mode === 'candidate' && canAdd
      ? (item: MatchResultItem) =>
          item.applicationId || !item.job ? null : (
            <Button size="sm" variant="outline" disabled={add.isPending} onClick={() => add.mutate({ jobId: item.job!.id, candidateIds: [id] })}>
              <Plus className="h-4 w-4" aria-hidden /> Add to job
            </Button>
          )
      : undefined;

  const notice = view ? aiNoticeText(view.provenance) : null;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Sparkles className="h-4 w-4 text-primary" aria-hidden />
            {mode === 'job' ? 'Matching candidates' : 'Matching jobs'}
          </CardTitle>
          <CardDescription>
            {view
              ? `Ranked ${ago(view.createdAt)}${view.createdBy ? ` by ${view.createdBy.name}` : ''} from ${view.considered} ${mode === 'job' ? 'candidates' : 'open jobs'}${view.usedVectors ? '' : ', skills and rules only'}.`
              : mode === 'job'
                ? 'Rank your candidates against this job by profile, skills, experience and location.'
                : 'Rank open jobs for this candidate.'}
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          {view ? <AiProvenanceBadge provenance={view.provenance} /> : null}
          {mode === 'job' && canAdd && selected.size > 0 ? (
            <Button size="sm" disabled={add.isPending} onClick={() => add.mutate({ jobId: id, candidateIds: [...selected] })}>
              <Plus className="h-4 w-4" aria-hidden /> Add {selected.size} to pipeline
            </Button>
          ) : null}
          <Button size="sm" variant={view ? 'outline' : 'default'} disabled={run.isPending} onClick={() => run.mutate()}>
            <RefreshCw className={run.isPending ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} aria-hidden />
            {view ? 'Refresh' : mode === 'job' ? 'Find candidates' : 'Find jobs'}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {notice ? <p className="text-sm text-muted-foreground">{notice}</p> : null}
        {latest.isLoading || run.isPending ? (
          <div className="space-y-2">
            {[0, 1, 2].map((index) => (
              <Skeleton key={index} className="h-20 w-full" />
            ))}
          </div>
        ) : !view ? (
          <EmptyState icon={Sparkles} title="Not ranked yet" description="Run a ranking to see the best fits, with the reasons for each score." />
        ) : !view.items.length ? (
          <EmptyState
            icon={Sparkles}
            title="No matches"
            description={mode === 'job' ? 'Add skills to the job, or more candidates to the workspace, and try again.' : 'There are no open jobs to rank.'}
          />
        ) : (
          <MatchResults
            items={view.items}
            mode={mode}
            selected={mode === 'job' && canAdd ? selected : undefined}
            onToggle={mode === 'job' && canAdd ? toggle : undefined}
            action={rowAction}
          />
        )}
      </CardContent>
    </Card>
  );
}
