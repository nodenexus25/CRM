'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, ChevronDown, ChevronRight, Pause, Pencil, Play, Plus, Send, Trash2 } from 'lucide-react';
import { Fragment, useState } from 'react';
import { toast } from 'sonner';

import { EXPORT_FORMAT_LABELS, type ReportDeliveryItem, type ReportScheduleItem } from '@talentflow/types';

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

import { ScheduleDialog } from './schedule-dialog';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const DELIVERY: Record<ReportDeliveryItem['status'], { label: string; variant: BadgeProps['variant'] }> = {
  SENT: { label: 'Sent', variant: 'success' },
  SKIPPED: { label: 'Skipped', variant: 'muted' },
  FAILED: { label: 'Failed', variant: 'destructive' },
};

/** Report schedules: mine (or every one, with company-wide reporting). */
export function SchedulesList() {
  const { has } = useSession();
  const canSchedule = has('report:schedule');
  const canSee = canSchedule || has('report:view_all');
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<{ schedule?: ReportScheduleItem } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const schedules = useQuery({
    queryKey: queryKeys.reportSchedules.list,
    queryFn: () => api.get<ReportScheduleItem[]>('/report-schedules'),
    enabled: canSee,
  });

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: queryKeys.reportSchedules.all });
  const action = useMutation({
    mutationFn: ({ id, verb }: { id: string; verb: 'pause' | 'resume' | 'run' }) =>
      api.post<ReportScheduleItem | ReportDeliveryItem>(`/report-schedules/${id}/${verb}`),
    onSuccess: (result, { verb }) => {
      invalidate();
      if (verb === 'run') {
        const delivery = result as ReportDeliveryItem;
        if (delivery.status === 'SENT') toast.success(`Sent to ${delivery.recipients.length} recipient(s)`);
        else if (delivery.status === 'SKIPPED') toast.message(delivery.error ?? 'Nothing was sent');
        else toast.error(delivery.error ?? 'The report could not be sent');
      } else {
        toast.success(verb === 'pause' ? 'Schedule paused' : 'Schedule resumed');
      }
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not update the schedule')),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete<void>(`/report-schedules/${id}`),
    onSuccess: () => {
      invalidate();
      toast.success('Schedule deleted');
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not delete')),
  });

  const header = (
    <PageHeader
      title="Scheduled reports"
      description="Reports emailed daily, weekly or monthly. Each runs with its owner’s access at send time."
      breadcrumbs={[{ label: 'Reports', href: '/reports' }, { label: 'Schedules' }]}
      actions={
        canSchedule ? (
          <Button onClick={() => setDialog({})}>
            <Plus className="size-4" aria-hidden="true" />
            New schedule
          </Button>
        ) : undefined
      }
    />
  );

  if (!canSee) {
    return (
      <div className="space-y-5">
        {header}
        <EmptyState title="Scheduling reports is not part of your role" description="Ask a workspace admin for scheduling access." />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {header}
      {schedules.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : schedules.isError ? (
        <EmptyState title="Could not load schedules" description={describeApiError(schedules.error)} />
      ) : schedules.data.length === 0 ? (
        <EmptyState
          icon={CalendarClock}
          title="No scheduled reports"
          description="Send a report to yourself or your team every week, without opening the app."
        />
      ) : (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8">
                  <span className="sr-only">History</span>
                </TableHead>
                <TableHead>Schedule</TableHead>
                <TableHead>When</TableHead>
                <TableHead>Recipients</TableHead>
                <TableHead>Next</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {schedules.data.map((item) => (
                <Fragment key={item.id}>
                  <TableRow>
                    <TableCell>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={open === item.id ? `Hide history of ${item.name}` : `Show history of ${item.name}`}
                        aria-expanded={open === item.id}
                        onClick={() => setOpen(open === item.id ? null : item.id)}
                      >
                        {open === item.id ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}
                      </Button>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{item.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {item.reportName} · {EXPORT_FORMAT_LABELS[item.format]}
                        {item.isOwner ? '' : ` · by ${item.owner.name}`}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm">
                      {item.description}
                      {item.status === 'paused' ? (
                        <Badge variant="warning" className="ml-2">
                          Paused
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-sm">
                      {item.recipients.length} recipient(s)
                      {item.externalRecipients.length ? (
                        <Badge variant="info" className="ml-2" title={item.externalRecipients.join(', ')}>
                          {item.externalRecipients.length} external
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{item.nextRunAt ? dateTime.format(new Date(item.nextRunAt)) : '—'}</TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {item.isOwner && canSchedule ? (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => action.mutate({ id: item.id, verb: 'run' })}
                              loading={action.isPending && action.variables?.id === item.id && action.variables.verb === 'run'}
                            >
                              <Send className="size-4" aria-hidden="true" />
                              Send now
                            </Button>
                            <Button size="icon" variant="ghost" aria-label={`Edit ${item.name}`} onClick={() => setDialog({ schedule: item })}>
                              <Pencil className="size-4" aria-hidden="true" />
                            </Button>
                          </>
                        ) : null}
                        {item.status === 'active' ? (
                          <Button size="icon" variant="ghost" aria-label={`Pause ${item.name}`} onClick={() => action.mutate({ id: item.id, verb: 'pause' })}>
                            <Pause className="size-4" aria-hidden="true" />
                          </Button>
                        ) : item.isOwner ? (
                          <Button size="icon" variant="ghost" aria-label={`Resume ${item.name}`} onClick={() => action.mutate({ id: item.id, verb: 'resume' })}>
                            <Play className="size-4" aria-hidden="true" />
                          </Button>
                        ) : null}
                        <ConfirmDialog
                          trigger={
                            <DialogTrigger asChild>
                              <Button size="icon" variant="ghost" aria-label={`Delete ${item.name}`}>
                                <Trash2 className="size-4" aria-hidden="true" />
                              </Button>
                            </DialogTrigger>
                          }
                          title="Delete this schedule?"
                          description="No more emails will be sent. Past deliveries are kept in the audit trail."
                          confirmLabel="Delete"
                          destructive
                          onConfirm={() => remove.mutateAsync(item.id)}
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                  {open === item.id ? (
                    <TableRow>
                      <TableCell />
                      <TableCell colSpan={5}>
                        <DeliveryHistory scheduleId={item.id} />
                      </TableCell>
                    </TableRow>
                  ) : null}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {dialog ? <ScheduleDialog schedule={dialog.schedule} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

function DeliveryHistory({ scheduleId }: { scheduleId: string }) {
  const history = useQuery({
    queryKey: queryKeys.reportSchedules.deliveries(scheduleId),
    queryFn: () => api.get<ReportDeliveryItem[]>(`/report-schedules/${scheduleId}/deliveries`),
  });
  if (history.isPending) return <Skeleton className="h-10 w-full" />;
  if (history.isError) return <p className="text-sm text-destructive">{describeApiError(history.error)}</p>;
  if (history.data.length === 0) return <p className="text-sm text-muted-foreground">Not sent yet.</p>;
  return (
    <ul className="space-y-1.5 text-sm" aria-label="Recent deliveries">
      {history.data.map((delivery) => (
        <li key={delivery.id} className="flex flex-wrap items-center gap-2">
          <Badge variant={DELIVERY[delivery.status].variant}>{DELIVERY[delivery.status].label}</Badge>
          <span>{dateTime.format(new Date(delivery.startedAt))}</span>
          <span className="text-muted-foreground">
            {delivery.trigger === 'manual' ? 'Sent manually' : 'On schedule'}
            {delivery.status === 'SENT' ? ` · ${delivery.recipients.length} recipient(s)` : ''}
            {delivery.rowCount !== null ? ` · ${delivery.rowCount} row(s)` : ''}
            {delivery.error ? ` · ${delivery.error}` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}
