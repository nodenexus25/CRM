'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, ServerCrash } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { DeadLetterItem, DeadLetterQuery, Paginated } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

type Status = DeadLetterQuery['status'];

const FILTERS: { value: Status; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'all', label: 'All' },
];

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Platform view of background jobs that ran out of retries, across every
 * workspace. Super admins only: the API refuses everyone else with a 403.
 */
export function FailedJobsList() {
  const { user } = useSession();
  const isSuperAdmin = Boolean(user?.isSuperAdmin);
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>('open');
  const [page, setPage] = useState(1);

  const deadLetters = useQuery({
    queryKey: queryKeys.admin.deadLetters(status, page),
    queryFn: () =>
      api.get<Paginated<DeadLetterItem>>('/admin/dead-letters', { query: { status, page, pageSize: 25 } }),
    enabled: isSuperAdmin,
  });

  const resolve = useMutation({
    mutationFn: (id: string) => api.post<{ resolved: true }>(`/admin/dead-letters/${id}/resolve`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.admin.deadLettersAll });
      toast.success('Marked as resolved');
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not resolve')),
  });

  const header = (
    <PageHeader
      title="Failed jobs"
      description="Background jobs that failed on every attempt, in all workspaces. Error text is redacted: no emails, phone numbers or credentials."
      breadcrumbs={[{ label: 'Platform' }, { label: 'Failed jobs' }]}
    />
  );

  if (!isSuperAdmin) {
    return (
      <div className="space-y-5">
        {header}
        <EmptyState title="Platform administrators only" description="This page is not part of any workspace role." />
      </div>
    );
  }

  const data = deadLetters.data;

  return (
    <div className="space-y-5">
      {header}

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by status">
        {FILTERS.map((filter) => (
          <Button
            key={filter.value}
            size="sm"
            variant={status === filter.value ? 'default' : 'outline'}
            aria-pressed={status === filter.value}
            onClick={() => {
              setStatus(filter.value);
              setPage(1);
            }}
          >
            {filter.label}
          </Button>
        ))}
      </div>

      {deadLetters.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : deadLetters.isError ? (
        <EmptyState title="Could not load failed jobs" description={describeApiError(deadLetters.error)} />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          icon={ServerCrash}
          title={status === 'open' ? 'No open failures' : 'Nothing here'}
          description="Jobs that fail on their last attempt show up here."
        />
      ) : (
        <>
          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Queue</TableHead>
                  <TableHead>Job</TableHead>
                  <TableHead>Workspace</TableHead>
                  <TableHead className="text-right">Attempts</TableHead>
                  <TableHead>Error</TableHead>
                  <TableHead>Failed</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>
                      <Badge variant="muted">{item.queue}</Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {item.jobName}
                      <p className="text-muted-foreground">{item.jobId}</p>
                    </TableCell>
                    <TableCell>{item.tenant?.name ?? '—'}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {item.attemptsMade}/{item.maxAttempts}
                    </TableCell>
                    <TableCell className="max-w-md">
                      <span className="font-medium">{item.errorName}</span>
                      <p className="break-words text-xs text-muted-foreground">{item.errorMessage}</p>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {dateTime.format(new Date(item.failedAt))}
                    </TableCell>
                    <TableCell>
                      {item.resolvedAt ? (
                        <Badge variant="success">Resolved</Badge>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => resolve.mutate(item.id)}
                          loading={resolve.isPending && resolve.variables === item.id}
                        >
                          <CheckCheck className="size-4" aria-hidden="true" />
                          Resolve
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {data.meta.pageCount > 1 ? (
            <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
              <span>
                Page {data.meta.page} of {data.meta.pageCount}
              </span>
              <Button size="sm" variant="outline" disabled={!data.meta.hasPrevious} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <Button size="sm" variant="outline" disabled={!data.meta.hasNext} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
