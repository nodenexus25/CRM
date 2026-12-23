'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  CLIENT_FEEDBACK_DECISION_LABELS,
  CLIENT_FEEDBACK_DECISIONS,
  SUBMISSION_STATUS_LABELS,
  type ClientFeedbackDecision,
  type ClientFeedbackRequest,
  type ClientFeedbackView,
  type PortalClientOverview,
  type PortalSubmission,
  type SubmissionStatus,
} from '@talentflow/types';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { describeApiError } from '@/lib/api-error';

import type { PortalApi } from './portal-api';

const ALL_JOBS = 'all';

function FeedbackForm({ submission, client, onSaved }: { submission: PortalSubmission; client: PortalApi; onSaved: (feedback: ClientFeedbackView) => void }) {
  const [decision, setDecision] = useState<ClientFeedbackDecision>('INTERESTED');
  const [comment, setComment] = useState('');
  const [availability, setAvailability] = useState('');
  const send = useMutation({
    mutationFn: (body: ClientFeedbackRequest) => client.post<ClientFeedbackView>(`/client/submissions/${submission.applicationId}/feedback`, body),
    onSuccess: (feedback) => {
      toast.success('Thanks, your recruiter has your feedback');
      setComment('');
      setAvailability('');
      onSaved(feedback);
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const id = submission.applicationId;
  return (
    <form
      className="space-y-3 rounded-md bg-muted/40 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        send.mutate({ decision, comment: comment.trim() || undefined, availability: decision === 'INTERVIEW_REQUESTED' ? availability.trim() || undefined : undefined });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[220px_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor={`decision-${id}`}>Your feedback</Label>
          <Select value={decision} onValueChange={(value) => setDecision(value as ClientFeedbackDecision)}>
            <SelectTrigger id={`decision-${id}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CLIENT_FEEDBACK_DECISIONS.map((value) => (
                <SelectItem key={value} value={value}>
                  {CLIENT_FEEDBACK_DECISION_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`comment-${id}`}>{decision === 'QUESTION' ? 'Your question' : decision === 'NOT_INTERESTED' ? 'Why not (helps us send better matches)' : 'Comment (optional)'}</Label>
          <Textarea id={`comment-${id}`} rows={2} maxLength={4000} value={comment} onChange={(event) => setComment(event.target.value)} />
        </div>
      </div>
      {decision === 'INTERVIEW_REQUESTED' ? (
        <div className="space-y-1.5">
          <Label htmlFor={`availability-${id}`}>When could you meet?</Label>
          <Input id={`availability-${id}`} maxLength={1000} placeholder="e.g. Tuesday or Wednesday afternoon" value={availability} onChange={(event) => setAvailability(event.target.value)} />
        </div>
      ) : null}
      <Button type="submit" size="sm" disabled={send.isPending}>
        Send feedback
      </Button>
    </form>
  );
}

/** The client portal: submitted candidates for the company's jobs, résumé view and feedback. */
export function ClientPortal({ client }: { client: PortalApi }) {
  const queryClient = useQueryClient();
  const key = ['portal', 'client'] as const;
  const overview = useQuery({ queryKey: key, queryFn: () => client.get<PortalClientOverview>('/client') });
  const [jobId, setJobId] = useState(ALL_JOBS);

  const openDocument = async (submission: PortalSubmission) => {
    // Opened before the await so pop-up blockers allow it; detached from this page.
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      const document = await client.get<{ url: string; fileName: string }>(`/client/submissions/${submission.applicationId}/document`);
      if (tab) tab.location.href = document.url;
      else window.location.assign(document.url);
      void queryClient.invalidateQueries({ queryKey: key });
    } catch (error) {
      tab?.close();
      toast.error(describeApiError(error));
    }
  };

  if (overview.isLoading) return <Skeleton className="h-96" />;
  if (overview.isError || !overview.data) return <p className="text-sm text-destructive">{describeApiError(overview.error)}</p>;
  const { jobs, submissions } = overview.data;
  const shown = jobId === ALL_JOBS ? submissions : submissions.filter((submission) => submission.job.id === jobId);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Candidates for {overview.data.client.name}</h2>
          <p className="text-sm text-muted-foreground">
            {submissions.length} submitted across {jobs.length} {jobs.length === 1 ? 'role' : 'roles'}
          </p>
        </div>
        {jobs.length > 1 ? (
          <div className="w-64 space-y-1.5">
            <Label htmlFor="portal-job">Role</Label>
            <Select value={jobId} onValueChange={setJobId}>
              <SelectTrigger id="portal-job">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_JOBS}>All roles</SelectItem>
                {jobs.map((job) => (
                  <SelectItem key={job.id} value={job.id}>
                    {job.title} ({job.submissions})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      {shown.length === 0 ? <p className="text-sm text-muted-foreground">No candidates have been submitted yet.</p> : null}

      {shown.map((submission) => (
        <Card key={submission.applicationId} data-testid="portal-submission">
          <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2 text-base">
                {submission.candidate.name}
                <Badge variant="outline">{SUBMISSION_STATUS_LABELS[submission.status as SubmissionStatus] ?? submission.status}</Badge>
              </CardTitle>
              <CardDescription>
                {[
                  submission.candidate.currentTitle,
                  submission.candidate.location,
                  submission.candidate.experienceYears !== null ? `${submission.candidate.experienceYears} yrs experience` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </CardDescription>
              <p className="text-xs text-muted-foreground">
                {submission.job.title} · submitted {new Date(submission.submittedAt).toLocaleDateString()}
              </p>
            </div>
            {submission.hasDocument ? (
              <Button variant="outline" size="sm" onClick={() => void openDocument(submission)}>
                <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                View profile
              </Button>
            ) : null}
          </CardHeader>
          <CardContent className="space-y-3">
            {submission.feedback.length > 0 ? (
              <ul className="space-y-1.5 text-sm">
                {submission.feedback.map((entry) => (
                  <li key={entry.id} className="text-muted-foreground">
                    <span className="font-medium text-foreground">{CLIENT_FEEDBACK_DECISION_LABELS[entry.decision]}</span>
                    {entry.comment ? ` — ${entry.comment}` : ''}
                    <span className="text-xs"> · {entry.contactName ?? 'You'}, {new Date(entry.createdAt).toLocaleDateString()}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {submission.status !== 'WITHDRAWN' ? <FeedbackForm submission={submission} client={client} onSaved={() => void queryClient.invalidateQueries({ queryKey: key })} /> : null}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
