'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileDown, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { EXPORT_FORMAT_LABELS, EXPORT_RETENTION_DAYS, type ExportJobItem, type ExportStatus } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DialogTrigger } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const STATUS: Record<ExportStatus, { label: string; variant: BadgeProps['variant'] }> = {
  QUEUED: { label: 'Queued', variant: 'muted' },
  RUNNING: { label: 'Running', variant: 'info' },
  COMPLETED: { label: 'Ready', variant: 'success' },
  FAILED: { label: 'Failed', variant: 'destructive' },
  EXPIRED: { label: 'Expired', variant: 'muted' },
};

function fileSize(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** My background exports: progress while they run, a download while they last. */
export function ExportsList() {
  const { has } = useSession();
  const canExport = has('report:export');
  const queryClient = useQueryClient();

  const exports = useQuery({
    queryKey: queryKeys.exports.list,
    queryFn: () => api.get<ExportJobItem[]>('/exports'),
    enabled: canExport,
    refetchInterval: (query) =>
      (query.state.data ?? []).some((item) => item.status === 'QUEUED' || item.status === 'RUNNING') ? 2_000 : false,
  });

  const download = useMutation({
    mutationFn: (id: string) => api.get<{ url: string; fileName: string }>(`/exports/${id}/download`),
    onSuccess: ({ url }) => {
      window.location.assign(url);
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not download')),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.delete<void>(`/exports/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.exports.all });
      toast.success('Export deleted');
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not delete')),
  });

  const header = (
    <PageHeader
      title="Exports"
      description={`Large exports run in the background, up to 50,000 rows. Files are kept for ${EXPORT_RETENTION_DAYS} days.`}
      breadcrumbs={[{ label: 'Reports', href: '/reports' }, { label: 'Exports' }]}
    />
  );

  if (!canExport) {
    return (
      <div className="space-y-5">
        {header}
        <EmptyState title="Exporting is not part of your role" description="Ask a workspace admin for export access." />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {header}
      {exports.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : exports.isError ? (
        <EmptyState title="Could not load exports" description={describeApiError(exports.error)} />
      ) : exports.data.length === 0 ? (
        <EmptyState
          icon={FileDown}
          title="No exports yet"
          description="Choose “Export in the background” on any report or custom report to create one."
        />
      ) : (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Report</TableHead>
                <TableHead>Format</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Rows</TableHead>
                <TableHead className="text-right">Size</TableHead>
                <TableHead>Requested</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {exports.data.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="font-medium">
                    {item.name}
                    {item.error ? <p className="text-xs font-normal text-destructive">{item.error}</p> : null}
                    {item.status === 'COMPLETED' && item.expiresAt ? (
                      <p className="text-xs font-normal text-muted-foreground">Available until {dateTime.format(new Date(item.expiresAt))}</p>
                    ) : null}
                  </TableCell>
                  <TableCell>{EXPORT_FORMAT_LABELS[item.format]}</TableCell>
                  <TableCell>
                    <Badge variant={STATUS[item.status].variant}>
                      {STATUS[item.status].label}
                      {item.status === 'RUNNING' ? ` · ${item.progress}%` : ''}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{item.rowCount?.toLocaleString() ?? '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{fileSize(item.fileSize)}</TableCell>
                  <TableCell className="text-muted-foreground">{dateTime.format(new Date(item.createdAt))}</TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      {item.status === 'COMPLETED' ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => download.mutate(item.id)}
                          loading={download.isPending && download.variables === item.id}
                        >
                          <Download className="size-4" aria-hidden="true" />
                          Download
                        </Button>
                      ) : null}
                      <ConfirmDialog
                        trigger={
                          <DialogTrigger asChild>
                            <Button size="icon" variant="ghost" aria-label={`Delete export ${item.name}`}>
                              <Trash2 className="size-4" aria-hidden="true" />
                            </Button>
                          </DialogTrigger>
                        }
                        title="Delete this export?"
                        description="The file is removed straight away."
                        confirmLabel="Delete"
                        destructive
                        onConfirm={() => remove.mutateAsync(item.id)}
                      />
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
