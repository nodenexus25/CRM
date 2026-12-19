'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import {
  EXPORT_FORMAT_LABELS,
  EXPORT_FORMATS,
  PERIOD_LABELS,
  SCHEDULE_FREQUENCIES,
  SCHEDULE_FREQUENCY_LABELS,
  STANDARD_REPORTS,
  WEEKDAY_LABELS,
  type CreateReportScheduleInput,
  type ExportFormat,
  type PeriodKey,
  type ReportScheduleItem,
  type SavedReportItem,
  type ScheduleFrequency,
} from '@talentflow/types';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

/** A schedule covers a rolling period: fixed custom ranges would repeat the same numbers forever. */
type RollingPeriod = Exclude<PeriodKey, 'custom'>;
const PERIODS = (Object.keys(PERIOD_LABELS) as PeriodKey[]).filter((key): key is RollingPeriod => key !== 'custom');

export type ScheduleSource = { source: 'standard'; reportKey: string; period?: RollingPeriod } | { source: 'saved'; savedReportId: string };

/** `standard:recruiter_activity` / `saved:<id>` */
function sourceKey(source: ScheduleSource | null): string {
  if (!source) return '';
  return source.source === 'standard' ? `standard:${source.reportKey}` : `saved:${source.savedReportId}`;
}

function parseRecipients(value: string): string[] {
  return value
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Create or edit a report schedule. With `source` the report is fixed (opened
 * from a report); without it the user picks one.
 */
export function ScheduleDialog({
  source: fixedSource,
  schedule,
  defaultName,
  onClose,
}: {
  source?: ScheduleSource;
  schedule?: ReportScheduleItem;
  defaultName?: string;
  onClose: () => void;
}) {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const editing = Boolean(schedule);
  const initialSource: ScheduleSource | null = schedule
    ? schedule.source === 'standard'
      ? { source: 'standard', reportKey: schedule.reportKey ?? '', period: schedule.params?.period }
      : { source: 'saved', savedReportId: schedule.savedReportId ?? '' }
    : fixedSource ?? null;

  const [picked, setPicked] = useState(sourceKey(initialSource));
  const [name, setName] = useState(schedule?.name ?? defaultName ?? '');
  const [period, setPeriod] = useState<RollingPeriod>(
    schedule?.params?.period ?? (initialSource?.source === 'standard' ? initialSource.period ?? 'last_week' : 'last_week'),
  );
  const [format, setFormat] = useState<ExportFormat>(schedule?.format ?? 'pdf');
  const [frequency, setFrequency] = useState<ScheduleFrequency>(schedule?.frequency ?? 'weekly');
  const [dayOfWeek, setDayOfWeek] = useState(String(schedule?.dayOfWeek ?? 1));
  const [dayOfMonth, setDayOfMonth] = useState(String(schedule?.dayOfMonth ?? 1));
  const [time, setTime] = useState(
    schedule ? `${String(schedule.hour).padStart(2, '0')}:${String(schedule.minute).padStart(2, '0')}` : '08:00',
  );
  const [timezone, setTimezone] = useState(schedule?.timezone ?? user?.timezone ?? 'UTC');
  const [recipients, setRecipients] = useState((schedule?.recipients ?? (user ? [user.email] : [])).join(', '));
  const [skipIfEmpty, setSkipIfEmpty] = useState(schedule?.skipIfEmpty ?? true);

  const saved = useQuery({
    queryKey: queryKeys.savedReports.list,
    queryFn: () => api.get<SavedReportItem[]>('/saved-reports'),
    enabled: !fixedSource && !editing,
  });

  const [kind, id] = picked.split(':') as ['standard' | 'saved' | '', string | undefined];
  const reportName =
    kind === 'standard'
      ? STANDARD_REPORTS.find((report) => report.key === id)?.name
      : saved.data?.find((report) => report.id === id)?.name ?? (fixedSource ? defaultName : schedule?.reportName);

  const save = useMutation({
    mutationFn: () => {
      const [hour, minute] = time.split(':').map(Number);
      const timing = {
        name: name.trim() || reportName || 'Scheduled report',
        format,
        frequency,
        hour: hour ?? 8,
        minute: minute ?? 0,
        dayOfWeek: frequency === 'weekly' ? Number(dayOfWeek) : null,
        dayOfMonth: frequency === 'monthly' ? Number(dayOfMonth) : null,
        timezone: timezone.trim() || undefined,
        recipients: parseRecipients(recipients),
        skipIfEmpty,
      };
      if (schedule) {
        return api.patch<ReportScheduleItem>(`/report-schedules/${schedule.id}`, {
          ...timing,
          ...(schedule.source === 'standard' ? { params: { ...(schedule.params ?? {}), period } } : {}),
        });
      }
      const body: CreateReportScheduleInput =
        kind === 'standard'
          ? { ...timing, source: 'standard', reportKey: id ?? '', params: { period } }
          : { ...timing, source: 'saved', savedReportId: id ?? '' };
      return api.post<ReportScheduleItem>('/report-schedules', body);
    },
    onSuccess: (item) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.reportSchedules.all });
      toast.success(editing ? 'Schedule saved' : `Scheduled: ${item.description}`);
      onClose();
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not save the schedule')),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!picked) {
      toast.error('Pick a report to send');
      return;
    }
    save.mutate();
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit schedule' : 'Email this report on a schedule'}</DialogTitle>
            <DialogDescription>
              It runs with your access at send time, so recipients see what you could see, in your reporting scope.
            </DialogDescription>
          </DialogHeader>

          {!fixedSource && !editing ? (
            <div className="space-y-1.5">
              <Label htmlFor="schedule-report">Report</Label>
              <Select value={picked} onValueChange={setPicked}>
                <SelectTrigger id="schedule-report">
                  <SelectValue placeholder="Pick a report" />
                </SelectTrigger>
                <SelectContent>
                  {STANDARD_REPORTS.map((report) => (
                    <SelectItem key={report.key} value={`standard:${report.key}`}>
                      {report.name}
                    </SelectItem>
                  ))}
                  {(saved.data ?? []).map((report) => (
                    <SelectItem key={report.id} value={`saved:${report.id}`}>
                      {report.name} (custom)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="schedule-name">Name</Label>
            <Input id="schedule-name" value={name} onChange={(event) => setName(event.target.value)} placeholder={reportName ?? 'Weekly numbers'} maxLength={120} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            {kind === 'standard' ? (
              <div className="space-y-1.5">
                <Label htmlFor="schedule-period">Covers</Label>
                <Select value={period} onValueChange={(value) => setPeriod(value as RollingPeriod)}>
                  <SelectTrigger id="schedule-period">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PERIODS.map((key) => (
                      <SelectItem key={key} value={key}>
                        {PERIOD_LABELS[key]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="schedule-format">Attach as</Label>
              <Select value={format} onValueChange={(value) => setFormat(value as ExportFormat)}>
                <SelectTrigger id="schedule-format">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPORT_FORMATS.map((key) => (
                    <SelectItem key={key} value={key}>
                      {EXPORT_FORMAT_LABELS[key]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="schedule-frequency">Repeat</Label>
              <Select value={frequency} onValueChange={(value) => setFrequency(value as ScheduleFrequency)}>
                <SelectTrigger id="schedule-frequency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SCHEDULE_FREQUENCIES.map((key) => (
                    <SelectItem key={key} value={key}>
                      {SCHEDULE_FREQUENCY_LABELS[key]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {frequency === 'weekly' ? (
              <div className="space-y-1.5">
                <Label htmlFor="schedule-weekday">On</Label>
                <Select value={dayOfWeek} onValueChange={setDayOfWeek}>
                  <SelectTrigger id="schedule-weekday">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {WEEKDAY_LABELS.map((label, index) => (
                      <SelectItem key={label} value={String(index)}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : frequency === 'monthly' ? (
              <div className="space-y-1.5">
                <Label htmlFor="schedule-monthday">Day</Label>
                <Select value={dayOfMonth} onValueChange={setDayOfMonth}>
                  <SelectTrigger id="schedule-monthday">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: 28 }, (_, index) => String(index + 1)).map((day) => (
                      <SelectItem key={day} value={day}>
                        {day}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div />
            )}
            <div className="space-y-1.5">
              <Label htmlFor="schedule-time">At</Label>
              <Input id="schedule-time" type="time" value={time} onChange={(event) => setTime(event.target.value)} required />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="schedule-timezone">Timezone</Label>
            <Input id="schedule-timezone" value={timezone} onChange={(event) => setTimezone(event.target.value)} placeholder="Asia/Kolkata" />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="schedule-recipients">Recipients</Label>
            <Textarea
              id="schedule-recipients"
              value={recipients}
              onChange={(event) => setRecipients(event.target.value)}
              rows={2}
              placeholder="name@company.com, another@company.com"
            />
            <p className="text-xs text-muted-foreground">
              Separate addresses with commas. People outside the workspace need the “Schedule reports externally” permission.
            </p>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-md border p-3">
            <Label htmlFor="schedule-skip" className="font-normal">
              Don’t send when the report is empty
            </Label>
            <Switch id="schedule-skip" checked={skipIfEmpty} onCheckedChange={setSkipIfEmpty} />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {editing ? 'Save schedule' : 'Schedule'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
