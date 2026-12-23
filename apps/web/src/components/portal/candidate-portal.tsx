'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, FileUp, MapPin, Video } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import {
  isResumeFileAllowed,
  PORTAL_APPLICATION_STATE_LABELS,
  RESUME_MAX_BYTES,
  SUPPORTED_RESUME_MIME_TYPES,
  type PortalApplication,
  type PortalApplicationState,
  type PortalCandidateOverview,
  type PortalResumeUpload,
  type UpdatePortalProfileRequest,
} from '@talentflow/types';

import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { describeApiError } from '@/lib/api-error';

import { formatWhen, type PortalApi } from './portal-api';

const STATE_VARIANT: Record<PortalApplicationState, BadgeProps['variant']> = {
  RECEIVED: 'secondary',
  IN_REVIEW: 'info',
  INTERVIEWING: 'info',
  OFFER: 'success',
  HIRED: 'success',
  NOT_SELECTED: 'muted',
  WITHDRAWN: 'muted',
  ON_HOLD: 'warning',
};

const PROFILE_FIELDS: { key: keyof UpdatePortalProfileRequest; label: string; type?: string }[] = [
  { key: 'phone', label: 'Phone', type: 'tel' },
  { key: 'currentTitle', label: 'Current title' },
  { key: 'currentCompany', label: 'Current company' },
  { key: 'headline', label: 'Headline' },
  { key: 'locationCity', label: 'City' },
  { key: 'locationCountry', label: 'Country' },
  { key: 'linkedinUrl', label: 'LinkedIn URL', type: 'url' },
];

function WithdrawDialog({ application, onWithdraw }: { application: PortalApplication | null; onWithdraw: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setOpen(Boolean(application));
    setReason('');
  }, [application]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Withdraw from {application?.jobTitle}?</DialogTitle>
          <DialogDescription>The recruiter is told straight away. You can always apply again later.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="withdraw-reason">Reason (optional)</Label>
          <Textarea id="withdraw-reason" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Keep my application
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onWithdraw(reason);
                setOpen(false);
              } finally {
                setBusy(false);
              }
            }}
          >
            Withdraw
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The candidate portal: applications, interviews, details and résumé. */
export function CandidatePortal({ client }: { client: PortalApi }) {
  const queryClient = useQueryClient();
  const key = ['portal', 'candidate'] as const;
  const overview = useQuery({ queryKey: key, queryFn: () => client.get<PortalCandidateOverview>('/candidate') });
  const [form, setForm] = useState<Record<string, string>>({});
  const [withdrawing, setWithdrawing] = useState<PortalApplication | null>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    const profile = overview.data?.profile;
    if (!profile) return;
    setForm(Object.fromEntries(PROFILE_FIELDS.map(({ key: field }) => [field, String(profile[field as keyof typeof profile] ?? '')])));
  }, [overview.data?.profile]);

  const save = useMutation({
    mutationFn: (body: UpdatePortalProfileRequest) => client.patch<PortalCandidateOverview>('/candidate/profile', body),
    onSuccess: (data) => {
      queryClient.setQueryData(key, data);
      toast.success('Your details are saved');
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const withdraw = async (reason: string) => {
    if (!withdrawing) return;
    try {
      const data = await client.post<PortalCandidateOverview>(`/candidate/applications/${withdrawing.id}/withdraw`, reason ? { reason } : {});
      queryClient.setQueryData(key, data);
      toast.success('Your application was withdrawn');
      setWithdrawing(null);
    } catch (error) {
      toast.error(describeApiError(error));
    }
  };

  const upload = async (file: File | null) => {
    if (!file) return;
    const type = file.type || (file.name.toLowerCase().endsWith('.txt') ? 'text/plain' : '');
    if (file.size > RESUME_MAX_BYTES) return toast.error('Résumés must be 10 MB or smaller.');
    if (!SUPPORTED_RESUME_MIME_TYPES.includes(type) || !isResumeFileAllowed(file.name, type)) return toast.error('Upload a PDF, Word, text or RTF file.');
    setUploading(true);
    try {
      const slot = await client.post<PortalResumeUpload>('/candidate/resume', { fileName: file.name, mimeType: type, sizeBytes: file.size });
      const put = await fetch(slot.url, { method: 'PUT', headers: slot.headers, body: file });
      if (!put.ok) throw new Error('The upload did not go through. Please try again.');
      await client.post('/candidate/resume/complete', { token: slot.token });
      toast.success('Thanks, your recruiter has your new résumé');
      void queryClient.invalidateQueries({ queryKey: key });
    } catch (error) {
      toast.error(describeApiError(error));
    } finally {
      setUploading(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const profile = overview.data?.profile;
    if (!profile) return;
    const changes: Record<string, string | null> = {};
    for (const { key: field } of PROFILE_FIELDS) {
      const next = (form[field] ?? '').trim();
      const before = String(profile[field as keyof typeof profile] ?? '');
      if (next !== before) changes[field] = next || null;
    }
    if (Object.keys(changes).length === 0) return toast.info('Nothing has changed');
    save.mutate(changes as UpdatePortalProfileRequest);
  };

  if (overview.isLoading) return <Skeleton className="h-96" />;
  if (overview.isError || !overview.data) return <p className="text-sm text-destructive">{describeApiError(overview.error)}</p>;
  const { applications, interviews, profile } = overview.data;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Your applications</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {applications.length === 0 ? <p className="text-sm text-muted-foreground">No applications to show yet.</p> : null}
          {applications.map((application) => (
            <div key={application.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3" data-testid="portal-application">
              <div>
                <p className="font-medium">{application.jobTitle}</p>
                <p className="text-xs text-muted-foreground">
                  {application.jobLocation ? `${application.jobLocation} · ` : ''}Applied {new Date(application.appliedAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={STATE_VARIANT[application.state]}>{PORTAL_APPLICATION_STATE_LABELS[application.state]}</Badge>
                {application.canWithdraw ? (
                  <Button variant="ghost" size="sm" onClick={() => setWithdrawing(application)}>
                    Withdraw
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Upcoming interviews</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {interviews.length === 0 ? <p className="text-sm text-muted-foreground">Nothing scheduled right now.</p> : null}
          {interviews.map((interview) => (
            <div key={interview.id} className="space-y-1 rounded-md border p-3">
              <p className="font-medium">
                {interview.title ?? `Round ${interview.round}`} · {interview.jobTitle}
              </p>
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <CalendarDays className="h-3.5 w-3.5" aria-hidden />
                {formatWhen(interview.start, interview.timezone)}
              </p>
              {interview.location ? (
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <MapPin className="h-3.5 w-3.5" aria-hidden />
                  {interview.location}
                </p>
              ) : null}
              {interview.meetingUrl && /^https:\/\//i.test(interview.meetingUrl) ? (
                <a href={interview.meetingUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
                  <Video className="h-3.5 w-3.5" aria-hidden />
                  Join the meeting
                </a>
              ) : null}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Your details</CardTitle>
          <CardDescription>Keep these up to date so your recruiter can reach you. Your email address is {profile.email ?? 'not set'}; ask your recruiter to change it.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
            {PROFILE_FIELDS.map(({ key: field, label, type }) => (
              <div key={field} className="space-y-1.5">
                <Label htmlFor={`portal-${field}`}>{label}</Label>
                <Input id={`portal-${field}`} type={type ?? 'text'} value={form[field] ?? ''} onChange={(event) => setForm({ ...form, [field]: event.target.value })} />
              </div>
            ))}
            <div className="sm:col-span-2">
              <Button type="submit" disabled={save.isPending}>
                Save details
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Résumé</CardTitle>
          <CardDescription>
            {profile.resume ? `On file: ${profile.resume.fileName} (${new Date(profile.resume.uploadedAt).toLocaleDateString()})` : 'No résumé on file yet.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center gap-3">
          <Label htmlFor="portal-resume" className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted">
            <FileUp className="h-4 w-4" aria-hidden />
            {uploading ? 'Uploading…' : 'Send a new résumé'}
          </Label>
          <input
            id="portal-resume"
            type="file"
            className="sr-only"
            accept=".pdf,.doc,.docx,.txt,.rtf"
            disabled={uploading}
            onChange={(event) => {
              void upload(event.target.files?.[0] ?? null);
              event.target.value = '';
            }}
          />
          <span className="text-xs text-muted-foreground">PDF, Word, text or RTF, up to 10 MB</span>
        </CardContent>
      </Card>

      <WithdrawDialog application={withdrawing} onWithdraw={withdraw} />
    </div>
  );
}
