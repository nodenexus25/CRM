'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { QueueJobItem, QueueJobState, QueueOverview } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

import { formatWhen, QueryState } from './console-ui';

const STATES: QueueJobState[] = ['failed', 'waiting', 'active', 'delayed', 'completed'];

/** Every background queue: counts, pause and resume, recent jobs, retry. Payloads never leave the server. */
export function QueueConsole() {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [state, setState] = useState<QueueJobState>('failed');

  const queues = useQuery({
    queryKey: queryKeys.admin.queues,
    queryFn: () => api.get<QueueOverview[]>('/admin/queues'),
    refetchInterval: 10_000,
  });
  const jobs = useQuery({
    queryKey: queryKeys.admin.queueJobs(selected ?? '', state),
    queryFn: () => api.get<QueueJobItem[]>(`/admin/queues/${selected}/jobs`, { query: { state, limit: 50 } }),
    enabled: Boolean(selected),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.admin.queues });
  const pause = useMutation({
    mutationFn: ({ name, paused }: { name: string; paused: boolean }) => api.post<QueueOverview>(`/admin/queues/${name}/${paused ? 'resume' : 'pause'}`),
    onSuccess: (queue) => {
      void refresh();
      toast.success(queue.paused ? `Paused ${queue.name}` : `Resumed ${queue.name}`);
    },
    onError: (error) => toast.error(describeApiError(error, 'Could not change the queue')),
  });
  const retry = useMutation({
    mutationFn: (jobId: string) => api.post(`/admin/queues/${selected}/jobs/${encodeURIComponent(jobId)}/retry`),
    onSuccess: () => {
      void refresh();
      toast.success('Job queued again');
    },
    onError: (error) => toast.error(describeApiError(error, 'Could not retry the job')),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Queues"
        description="Background work across every workspace. Pausing a queue stops workers from taking new jobs; nothing is lost."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Queues' }]}
      />

      <QueryState isPending={queues.isPending} error={queues.error}>
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Queue</TableHead>
                {['Waiting', 'Active', 'Delayed', 'Failed', 'Completed'].map((label) => (
                  <TableHead key={label} className="text-right">
                    {label}
                  </TableHead>
                ))}
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(queues.data ?? []).map((queue) => (
                <TableRow key={queue.name} data-state={selected === queue.name ? 'selected' : undefined}>
                  <TableCell>
                    <button type="button" className="font-mono text-sm font-medium text-primary hover:underline" onClick={() => setSelected(queue.name)}>
                      {queue.name}
                    </button>
                    {queue.paused ? <Badge variant="warning" className="ml-2">paused</Badge> : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{queue.counts.waiting + queue.counts.prioritized}</TableCell>
                  <TableCell className="text-right tabular-nums">{queue.counts.active}</TableCell>
                  <TableCell className="text-right tabular-nums">{queue.counts.delayed}</TableCell>
                  <TableCell className={`text-right tabular-nums ${queue.counts.failed ? 'text-destructive' : ''}`}>{queue.counts.failed}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{queue.counts.completed}</TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="outline" onClick={() => pause.mutate({ name: queue.name, paused: queue.paused })}>
                      {queue.paused ? <Play className="size-4" aria-hidden="true" /> : <Pause className="size-4" aria-hidden="true" />}
                      {queue.paused ? 'Resume' : 'Pause'}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </QueryState>

      {selected ? (
        <section className="space-y-3" aria-label={`Jobs in ${selected}`}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-2 font-mono text-sm font-semibold">{selected}</h2>
            {STATES.map((value) => (
              <Button key={value} size="sm" variant={state === value ? 'default' : 'outline'} aria-pressed={state === value} onClick={() => setState(value)}>
                {value}
              </Button>
            ))}
          </div>
          <QueryState isPending={jobs.isPending} error={jobs.error}>
            {!jobs.data?.length ? (
              <EmptyState title={`No ${state} jobs`} description="Completed and failed jobs are kept for a while, then trimmed." />
            ) : (
              <div className="rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Job</TableHead>
                      <TableHead>Workspace</TableHead>
                      <TableHead className="text-right">Attempts</TableHead>
                      <TableHead>Reason</TableHead>
                      <TableHead>Queued</TableHead>
                      <TableHead>Finished</TableHead>
                      <TableHead>
                        <span className="sr-only">Actions</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {jobs.data.map((job) => (
                      <TableRow key={job.id}>
                        <TableCell className="font-mono text-xs">
                          {job.name}
                          <p className="text-muted-foreground">{job.id}</p>
                        </TableCell>
                        <TableCell className="font-mono text-xs">{job.tenantId ?? '—'}</TableCell>
                        <TableCell className="text-right tabular-nums">{job.attemptsMade}</TableCell>
                        <TableCell className="max-w-sm break-words text-xs text-muted-foreground">{job.failedReason ?? '—'}</TableCell>
                        <TableCell className="whitespace-nowrap text-muted-foreground">{formatWhen(job.timestamp)}</TableCell>
                        <TableCell className="whitespace-nowrap text-muted-foreground">{formatWhen(job.finishedOn)}</TableCell>
                        <TableCell>
                          {state === 'failed' ? (
                            <Button size="sm" variant="outline" loading={retry.isPending && retry.variables === job.id} onClick={() => retry.mutate(job.id)}>
                              <RotateCcw className="size-4" aria-hidden="true" />
                              Retry
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </QueryState>
        </section>
      ) : null}
    </div>
  );
}
