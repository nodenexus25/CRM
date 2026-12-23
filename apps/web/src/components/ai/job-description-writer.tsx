'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  JD_TONE_LABELS,
  JD_TONES,
  SENIORITY_LABELS,
  SENIORITY_LEVELS,
  type AiStatusView,
  type GenerateJobDescriptionInput,
  type JdTone,
  type JobDescriptionDraft,
  type SeniorityLevel,
} from '@talentflow/types';

import { AiProvenanceBadge, aiNoticeText } from '@/components/ai/ai-provenance';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

export type JobDescriptionFields = JobDescriptionDraft['fields'];

/** What the job form already knows; the dialog asks for the rest. */
export type JobBrief = Pick<GenerateJobDescriptionInput, 'title' | 'jobId' | 'jobType' | 'remoteType' | 'location' | 'minExperienceYears' | 'maxExperienceYears'>;

const splitList = (value: string) =>
  value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 30);

/**
 * "Write with AI" in the job form (Phase 6 / Module 2). Drafts the
 * description, requirements and responsibilities from a short brief; the
 * recruiter reviews the draft and nothing is saved until the job is.
 */
export function JobDescriptionWriter({ getBrief, onApply }: { getBrief: () => JobBrief; onApply: (fields: JobDescriptionFields) => void }) {
  const { has } = useSession();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState<JobBrief>({ title: '' });
  const [seniority, setSeniority] = useState<SeniorityLevel | ''>('');
  const [tone, setTone] = useState<JdTone>('professional');
  const [skills, setSkills] = useState('');
  const [niceToHave, setNiceToHave] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [notes, setNotes] = useState('');
  const [result, setResult] = useState<JobDescriptionDraft | null>(null);

  const allowed = has('ai:use') && has('job:create');
  const status = useQuery({ queryKey: queryKeys.ai.status, queryFn: () => api.get<AiStatusView>('/ai/status'), enabled: allowed });

  const draft = useMutation({
    mutationFn: () =>
      api.post<JobDescriptionDraft>('/ai/job-description', {
        ...brief,
        seniority: seniority || undefined,
        tone,
        skills: splitList(skills),
        niceToHave: splitList(niceToHave),
        companyName: companyName.trim() || undefined,
        notes: notes.trim() || undefined,
      } satisfies GenerateJobDescriptionInput),
    onSuccess: (response) => {
      setResult(response);
      void queryClient.invalidateQueries({ queryKey: queryKeys.ai.status });
      const notice = aiNoticeText(response.provenance);
      if (notice) toast.message(notice);
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  if (!allowed || !status.data?.enabled) return null;
  const cost = status.data.costs.job_description;
  const paid = status.data.provider !== 'heuristic';

  const start = () => {
    setBrief(getBrief());
    setResult(null);
    setOpen(true);
  };

  const apply = () => {
    if (!result) return;
    onApply(result.fields);
    setOpen(false);
    toast.success('Draft added to the job. Review it before saving.');
  };

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={start}>
        <Sparkles className="h-4 w-4" aria-hidden /> Write with AI
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" aria-hidden /> Write the job description
            </DialogTitle>
            <DialogDescription>
              {brief.title ? `For “${brief.title}”. ` : ''}Add what you know; the draft uses only these facts and never invents pay or benefits.
            </DialogDescription>
          </DialogHeader>

          {!brief.title || brief.title.trim().length < 2 ? (
            <p className="text-sm text-destructive">Enter a job title in the form first.</p>
          ) : result ? (
            <div className="max-h-[55vh] space-y-3 overflow-y-auto text-sm" data-testid="jd-draft">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">Using it replaces the role description, responsibilities and requirements in the form.</p>
                <AiProvenanceBadge provenance={result.provenance} />
              </div>
              {result.warnings.length ? (
                <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100" role="status">
                  <p className="mb-1 flex items-center gap-1 font-medium">
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Wording to review
                  </p>
                  <ul className="list-disc pl-4">
                    {result.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <DraftSection title="Role description" text={result.fields.description} />
              <DraftSection title="Responsibilities" text={result.fields.responsibilities} />
              <DraftSection title="Requirements" text={result.fields.requirements} />
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="jd-seniority">Seniority</Label>
                <Select value={seniority || undefined} onValueChange={(value) => setSeniority(value as SeniorityLevel)}>
                  <SelectTrigger id="jd-seniority" aria-label="Seniority">
                    <SelectValue placeholder="Not specified" />
                  </SelectTrigger>
                  <SelectContent>
                    {SENIORITY_LEVELS.map((level) => (
                      <SelectItem key={level} value={level}>
                        {SENIORITY_LABELS[level]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="jd-tone">Tone</Label>
                <Select value={tone} onValueChange={(value) => setTone(value as JdTone)}>
                  <SelectTrigger id="jd-tone" aria-label="Tone">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {JD_TONES.map((value) => (
                      <SelectItem key={value} value={value}>
                        {JD_TONE_LABELS[value]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="jd-skills">Must-have skills</Label>
                <Input id="jd-skills" value={skills} onChange={(event) => setSkills(event.target.value)} placeholder="React, TypeScript" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="jd-nice">Nice-to-have skills</Label>
                <Input id="jd-nice" value={niceToHave} onChange={(event) => setNiceToHave(event.target.value)} placeholder="GraphQL" />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="jd-company">Company name (leave blank to keep the client confidential)</Label>
                <Input id="jd-company" value={companyName} onChange={(event) => setCompanyName(event.target.value)} maxLength={200} />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="jd-notes">Anything else</Label>
                <Textarea
                  id="jd-notes"
                  rows={4}
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  maxLength={4000}
                  placeholder="Team, projects, real benefits, how the role grows…"
                />
              </div>
            </div>
          )}

          <DialogFooter className="gap-2">
            {result ? (
              <>
                <Button type="button" variant="outline" onClick={() => setResult(null)}>
                  Back to the brief
                </Button>
                <Button type="button" onClick={apply}>
                  Use this draft
                </Button>
              </>
            ) : (
              <Button type="button" onClick={() => draft.mutate()} disabled={draft.isPending || !brief.title || brief.title.trim().length < 2}>
                <Sparkles className="h-4 w-4" aria-hidden />
                {draft.isPending ? 'Writing…' : 'Write draft'}
                {paid && cost > 0 ? <span className="text-xs opacity-70">· {cost} credits</span> : null}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function DraftSection({ title, text }: { title: string; text: string }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      <p className="whitespace-pre-line rounded-md border bg-muted/30 p-3">{text}</p>
    </section>
  );
}
