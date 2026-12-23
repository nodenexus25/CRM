'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, Globe, Rss } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { JOB_BOARD_LABELS, type CareersSettingsView, type UpdateCareersSettingsRequest } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { apiBaseUrl, env } from '@/lib/env';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const MODE_LABELS = { live: 'Ready', fake: 'Test mode', off: 'Not connected' } as const;

/** Settings → Careers page (Phase 6 / Module 3). */
export default function CareersSettingsPage() {
  const { has } = useSession();
  const canManage = has('tenant:manage_settings');
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: queryKeys.careers.settings, queryFn: () => api.get<CareersSettingsView>('/careers/settings') });

  const [draft, setDraft] = useState({ headline: '', intro: '', privacyNotice: '', privacyPolicyUrl: '' });
  useEffect(() => {
    if (!settings.data) return;
    setDraft({
      headline: settings.data.headline,
      intro: settings.data.intro,
      privacyNotice: settings.data.privacyNotice,
      privacyPolicyUrl: settings.data.privacyPolicyUrl ?? '',
    });
  }, [settings.data]);

  const save = useMutation({
    mutationFn: (input: UpdateCareersSettingsRequest) => api.put<CareersSettingsView>('/careers/settings', input),
    onSuccess: (view) => {
      queryClient.setQueryData(queryKeys.careers.settings, view);
      void queryClient.invalidateQueries({ queryKey: queryKeys.careers.all });
      toast.success('Careers page saved');
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const view = settings.data;
  const publicUrl = view ? `${env.appUrl}${view.careersPath}` : '';
  const copy = (value: string) => {
    void navigator.clipboard?.writeText(value).then(() => toast.success('Copied'));
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Careers page" description="A public page for your open jobs, an application form, and feeds for job boards." />

      {settings.isLoading || !view ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Globe className="h-4 w-4 text-primary" aria-hidden /> Your careers page
              </CardTitle>
              <CardDescription>
                Jobs appear here when they are open and you choose “Show on the careers page” on the job. {view.publishedJobs} live now.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between gap-4 rounded-md border p-3">
                <div>
                  <Label htmlFor="careers-enabled" className="font-medium">
                    Publish the careers page
                  </Label>
                  <p className="text-sm text-muted-foreground">{canManage ? 'Anyone with the link can see open jobs and apply.' : 'Only an admin can change this.'}</p>
                </div>
                <Switch id="careers-enabled" checked={view.enabled} disabled={!canManage || save.isPending} onCheckedChange={(enabled) => save.mutate({ enabled })} />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <code className="rounded bg-muted px-2 py-1" data-testid="careers-url">
                  {publicUrl}
                </code>
                <Button type="button" variant="ghost" size="sm" onClick={() => copy(publicUrl)}>
                  <Copy className="h-4 w-4" aria-hidden /> Copy
                </Button>
                {view.enabled ? (
                  <Button asChild variant="outline" size="sm">
                    <a href={view.careersPath} target="_blank" rel="noreferrer">
                      <ExternalLink className="h-4 w-4" aria-hidden /> Open
                    </a>
                  </Button>
                ) : null}
              </div>

              <form
                className="grid gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  save.mutate({ ...draft, privacyPolicyUrl: draft.privacyPolicyUrl.trim() || null });
                }}
              >
                <fieldset disabled={!canManage || save.isPending} className="grid gap-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="careers-headline">Headline</Label>
                    <Input id="careers-headline" maxLength={120} placeholder={`Careers at your company`} value={draft.headline} onChange={(event) => setDraft({ ...draft, headline: event.target.value })} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="careers-intro">Introduction</Label>
                    <Textarea id="careers-intro" rows={4} maxLength={4000} value={draft.intro} onChange={(event) => setDraft({ ...draft, intro: event.target.value })} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="careers-privacy">Privacy notice on the application form</Label>
                    <Textarea id="careers-privacy" rows={3} maxLength={4000} value={draft.privacyNotice} onChange={(event) => setDraft({ ...draft, privacyNotice: event.target.value })} />
                    <p className="text-xs text-muted-foreground">Applicants must agree to this before they can apply. Their agreement is recorded on the candidate.</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="careers-policy">Privacy policy link (optional)</Label>
                    <Input id="careers-policy" type="url" placeholder="https://…" value={draft.privacyPolicyUrl} onChange={(event) => setDraft({ ...draft, privacyPolicyUrl: event.target.value })} />
                  </div>
                  <div className="flex items-center justify-between gap-4 rounded-md border p-3">
                    <div>
                      <Label htmlFor="careers-pay" className="font-medium">
                        Show pay ranges
                      </Label>
                      <p className="text-sm text-muted-foreground">On job pages and in the Indeed feed and search data. Off keeps pay private.</p>
                    </div>
                    <Switch id="careers-pay" checked={view.showPay} onCheckedChange={(showPay) => save.mutate({ showPay })} />
                  </div>
                  {canManage ? (
                    <div>
                      <Button type="submit" loading={save.isPending}>
                        Save
                      </Button>
                    </div>
                  ) : null}
                </fieldset>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Rss className="h-4 w-4 text-primary" aria-hidden /> Job boards
              </CardTitle>
              <CardDescription>
                Feed boards read these addresses; register them once with the board. A job is listed in a feed after you post it there from the job’s Publishing tab.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <ul className="space-y-2" aria-label="Feeds">
                {view.feeds.map((feed) => {
                  const url = `${apiBaseUrl}${feed.path}`;
                  return (
                    <li key={feed.board} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="w-40 font-medium">{JOB_BOARD_LABELS[feed.board]}</span>
                      <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1">{url}</code>
                      <Button type="button" variant="ghost" size="sm" onClick={() => copy(url)} aria-label={`Copy the ${JOB_BOARD_LABELS[feed.board]} feed address`}>
                        <Copy className="h-4 w-4" aria-hidden />
                      </Button>
                    </li>
                  );
                })}
              </ul>
              <div className="flex flex-wrap gap-2 pt-2">
                {view.boards
                  .filter((board) => board.kind === 'api')
                  .map((board) => (
                    <Badge key={board.board} variant={board.mode === 'live' ? 'secondary' : 'outline'}>
                      {JOB_BOARD_LABELS[board.board]}: {MODE_LABELS[board.mode]}
                    </Badge>
                  ))}
              </div>
              <p className="text-xs text-muted-foreground">Naukri and Dice need partner credentials, set by the platform operator. Until then they are not connected (or in test mode outside production).</p>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
