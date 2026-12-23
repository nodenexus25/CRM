'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Globe, Send, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import {
  JOB_BOARD_LABELS,
  POSTING_STATUS_LABELS,
  type JobBoard,
  type JobPostingView,
  type JobPublishingView,
  type UpdateJobPublishingRequest,
} from '@talentflow/types';

import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

const STATUS_VARIANT: Record<JobPostingView['status'], BadgeProps['variant']> = {
  PENDING: 'secondary',
  LIVE: 'success',
  FAILED: 'destructive',
  REMOVED: 'muted',
};

/** Job → Publishing (Phase 6 / Module 3): careers page and job boards. */
export function JobPublishingPanel({ jobId }: { jobId: string }) {
  const queryClient = useQueryClient();
  const key = queryKeys.careers.publishing(jobId);
  const publishing = useQuery({
    queryKey: key,
    queryFn: () => api.get<JobPublishingView>(`/jobs/${jobId}/publishing`),
    refetchInterval: (query) => (query.state.data?.postings.some((posting) => posting.status === 'PENDING') ? 3000 : false),
  });
  const [slug, setSlug] = useState('');
  useEffect(() => setSlug(publishing.data?.slug ?? ''), [publishing.data?.slug]);

  const onSuccess = (view: JobPublishingView) => queryClient.setQueryData(key, view);
  const onError = (error: unknown) => toast.error(describeApiError(error));

  const update = useMutation({
    mutationFn: (input: UpdateJobPublishingRequest) => api.put<JobPublishingView>(`/jobs/${jobId}/publishing`, input),
    onSuccess: (view) => {
      onSuccess(view);
      toast.success(view.publishOnCareers ? 'Shown on the careers page' : 'Taken off the careers page and every board');
    },
    onError,
  });
  const post = useMutation({
    mutationFn: (board: JobBoard) => api.post<JobPublishingView>(`/jobs/${jobId}/postings`, { board }),
    onSuccess: (view, board) => {
      onSuccess(view);
      toast.success(`Posted to ${JOB_BOARD_LABELS[board]}`);
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (board: JobBoard) => api.delete<JobPublishingView>(`/jobs/${jobId}/postings/${board}`),
    onSuccess: (view, board) => {
      onSuccess(view);
      toast.success(`Removing from ${JOB_BOARD_LABELS[board]}`);
    },
    onError,
  });

  if (publishing.isLoading) return <Skeleton className="h-64 w-full" />;
  if (publishing.isError || !publishing.data) return <p className="text-sm text-destructive">{describeApiError(publishing.error)}</p>;
  const view = publishing.data;
  const busy = update.isPending || post.isPending || remove.isPending;
  const canPost = view.blockers.length === 0;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Globe className="h-4 w-4 text-primary" aria-hidden /> Careers page
          </CardTitle>
          <CardDescription>
            {view.careersEnabled ? (
              'Open jobs shown here can be found by search engines and applied for directly.'
            ) : (
              <>
                The careers page is off. <Link href="/settings/careers" className="underline">Turn it on in Settings</Link>.
              </>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4 rounded-md border p-3">
            <Label htmlFor="publish-on-careers" className="font-medium">
              Show on the careers page
            </Label>
            <Switch id="publish-on-careers" checked={view.publishOnCareers} disabled={busy} onCheckedChange={(checked) => update.mutate({ publishOnCareers: checked })} />
          </div>
          {view.publishOnCareers ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                update.mutate({ publishOnCareers: true, slug: slug.trim() });
              }}
            >
              <div className="min-w-64 flex-1 space-y-1.5">
                <Label htmlFor="job-slug">Web address</Label>
                <Input id="job-slug" value={slug} onChange={(event) => setSlug(event.target.value.toLowerCase())} maxLength={80} />
              </div>
              <Button type="submit" variant="outline" disabled={busy || !slug.trim() || slug === view.slug}>
                Save address
              </Button>
              {view.careersPath ? (
                <Button asChild variant="ghost">
                  <a href={view.careersPath} target="_blank" rel="noreferrer">
                    <ExternalLink className="h-4 w-4" aria-hidden /> View page
                  </a>
                </Button>
              ) : null}
            </form>
          ) : null}
          {view.blockers.length ? (
            <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted-foreground" aria-label="Before you can publish">
              {view.blockers.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Job boards</CardTitle>
          <CardDescription>Feed boards pick the job up on their next read (usually within a few hours). API boards are sent now.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-y rounded-md border" aria-label="Job boards">
            {view.boards.map((option) => {
              const posting = view.postings.find((row) => row.board === option.board);
              const active = posting && posting.status !== 'REMOVED' && !(posting.status === 'PENDING' && posting.removedAt);
              return (
                <li key={option.board} className="flex flex-wrap items-center gap-3 p-3" data-testid={`board-${option.board}`}>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{JOB_BOARD_LABELS[option.board]}</p>
                    <p className="text-xs text-muted-foreground">
                      {option.kind === 'feed' ? 'XML feed' : option.mode === 'off' ? 'Not connected on this installation' : option.mode === 'fake' ? 'API (test mode)' : 'API'}
                      {posting?.error ? ` · ${posting.error}` : ''}
                    </p>
                  </div>
                  {posting ? (
                    <Badge variant={STATUS_VARIANT[posting.status]}>{posting.status === 'PENDING' && posting.removedAt ? 'Removing' : POSTING_STATUS_LABELS[posting.status]}</Badge>
                  ) : null}
                  {posting?.externalUrl ? (
                    <a href={posting.externalUrl} target="_blank" rel="noreferrer" className="text-sm underline">
                      Open
                    </a>
                  ) : null}
                  {active ? (
                    <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => remove.mutate(option.board)}>
                      <Trash2 className="h-4 w-4" aria-hidden /> Remove
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" size="sm" disabled={busy || !canPost || option.mode === 'off'} onClick={() => post.mutate(option.board)}>
                      <Send className="h-4 w-4" aria-hidden /> {posting?.status === 'FAILED' ? 'Retry' : 'Post'}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
