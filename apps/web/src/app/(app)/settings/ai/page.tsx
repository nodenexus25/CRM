'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cpu, DatabaseZap, ShieldCheck, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  AI_FEATURE_LABELS,
  AI_FEATURES,
  type AiFeature,
  type AiRequestItem,
  type AiStatusView,
  type EmbeddingCoverage,
  type Paginated,
  type TenantDetail,
} from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const PROVIDER_NAMES: Record<AiStatusView['provider'], string> = {
  anthropic: 'Claude (Anthropic)',
  openai: 'OpenAI',
  heuristic: 'Built-in rules (offline)',
};

const COST_FEATURES = AI_FEATURES.filter((feature) => feature !== 'resume_parse');

export default function AiSettingsPage() {
  const { has } = useSession();
  const canManage = has('tenant:manage_settings');
  const queryClient = useQueryClient();
  const [feature, setFeature] = useState<AiFeature | 'all'>('all');

  const status = useQuery({ queryKey: queryKeys.ai.status, queryFn: () => api.get<AiStatusView>('/ai/status') });
  const requests = useQuery({
    queryKey: queryKeys.ai.requests(feature),
    queryFn: () =>
      api.get<Paginated<AiRequestItem>>('/ai/requests', { query: { pageSize: 25, ...(feature === 'all' ? {} : { feature }) } }),
    enabled: canManage,
  });

  const coverage = useQuery({
    queryKey: queryKeys.matching.coverage,
    queryFn: () => api.get<EmbeddingCoverage>('/matching/coverage'),
    enabled: has('ai:use'),
  });
  const backfill = useMutation({
    mutationFn: () => api.post<{ queued: true }>('/matching/backfill', {}),
    onSuccess: () => toast.success('Embedding started. Matching uses new records as they finish.'),
    onError: (error) => toast.error(describeApiError(error)),
  });

  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.patch<TenantDetail>('/workspace', { settings: { aiEnabled: enabled } }),
    onSuccess: (_detail, enabled) => {
      toast.success(enabled ? 'AI is on for this workspace' : 'AI is off for this workspace');
      void queryClient.invalidateQueries({ queryKey: queryKeys.ai.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspace.detail });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const view = status.data;
  const external = view?.provider !== 'heuristic' || view?.embeddings.provider !== 'local';
  const creditPercent = view?.credits.limit ? Math.min(100, Math.round((view.credits.used / view.credits.limit) * 100)) : null;

  return (
    <div className="space-y-6">
      <PageHeader title="AI" description="Matching, summaries, job descriptions and semantic search." />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Sparkles className="h-4 w-4 text-primary" aria-hidden /> AI in this workspace
          </CardTitle>
          <CardDescription>
            When AI is off, no AI feature runs and nothing is sent to a model provider.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {status.isLoading || !view ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            <>
              <div className="flex items-center justify-between gap-4 rounded-md border p-3">
                <div>
                  <Label htmlFor="ai-enabled" className="font-medium">
                    Use AI features
                  </Label>
                  <p className="text-sm text-muted-foreground">
                    {canManage ? 'Applies to everyone in the workspace.' : 'Only an admin can change this.'}
                  </p>
                </div>
                <Switch
                  id="ai-enabled"
                  checked={view.workspaceEnabled}
                  disabled={!canManage || toggle.isPending}
                  onCheckedChange={(checked) => toggle.mutate(checked)}
                />
              </div>

              <dl className="grid gap-4 sm:grid-cols-3">
                <div>
                  <dt className="text-xs uppercase text-muted-foreground">Language model</dt>
                  <dd className="mt-1 font-medium" data-testid="ai-provider">
                    {PROVIDER_NAMES[view.provider]}
                  </dd>
                  {view.model ? <dd className="text-xs text-muted-foreground">{view.model}</dd> : null}
                </div>
                <div>
                  <dt className="text-xs uppercase text-muted-foreground">Embeddings</dt>
                  <dd className="mt-1 font-medium">{view.embeddings.provider === 'openai' ? 'OpenAI' : 'Local (offline)'}</dd>
                  <dd className="text-xs text-muted-foreground">{view.embeddings.model}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-muted-foreground">Credits this month</dt>
                  <dd className="mt-1 font-medium" data-testid="ai-credits">
                    {view.credits.used.toLocaleString()} {view.credits.limit === null ? '(unlimited)' : `of ${view.credits.limit.toLocaleString()}`}
                  </dd>
                  {creditPercent !== null ? (
                    <div className="mt-2 h-1.5 w-full rounded-full bg-muted" aria-hidden>
                      <div className="h-1.5 rounded-full bg-primary" style={{ width: `${creditPercent}%` }} />
                    </div>
                  ) : null}
                </div>
              </dl>
              {!view.enabled && view.workspaceEnabled ? (
                <p className="text-sm text-muted-foreground">AI features are not available on this installation.</p>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Cpu className="h-4 w-4" aria-hidden /> What costs credits
            </CardTitle>
            <CardDescription>Credits are charged only when a model answers. Offline results are free.</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableBody>
                {COST_FEATURES.map((key) => (
                  <TableRow key={key}>
                    <TableCell>{AI_FEATURE_LABELS[key]}</TableCell>
                    <TableCell className="text-right tabular-nums">{view?.costs[key] ?? '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="mt-3 text-xs text-muted-foreground">Résumé parsing has its own monthly allowance.</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4" aria-hidden /> Your data
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            {external ? (
              <p>
                To answer, the text of the records involved (a résumé, a job description, a search) is sent to the model provider
                shown above. Providers process it under their API terms and do not train on it.
              </p>
            ) : (
              <p>Everything runs on our servers. Nothing is sent to an outside model provider.</p>
            )}
            <p>Contact details are left out of summaries and matching. Every request is logged below with what it cost.</p>
          </CardContent>
        </Card>
      </div>

      {coverage.data ? (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <DatabaseZap className="h-4 w-4" aria-hidden /> Matching index
              </CardTitle>
              <CardDescription>Candidates and jobs are indexed for matching and AI search a few minutes after they change.</CardDescription>
            </div>
            {canManage ? (
              <Button size="sm" variant="outline" disabled={backfill.isPending || !view?.workspaceEnabled} onClick={() => backfill.mutate()}>
                Index everything now
              </Button>
            ) : null}
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-3 text-sm">
            <div>
              <p className="text-xs uppercase text-muted-foreground">Candidates</p>
              <p className="mt-1 font-medium tabular-nums" data-testid="coverage-candidates">
                {coverage.data.candidates.embedded.toLocaleString()} of {coverage.data.candidates.total.toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase text-muted-foreground">Open and draft jobs</p>
              <p className="mt-1 font-medium tabular-nums">
                {coverage.data.jobs.embedded.toLocaleString()} of {coverage.data.jobs.total.toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase text-muted-foreground">Model</p>
              <p className="mt-1 font-medium">{coverage.data.model}</p>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {canManage ? (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
            <div>
              <CardTitle className="text-base">Recent requests</CardTitle>
              <CardDescription>The last 25 AI requests in this workspace.</CardDescription>
            </div>
            <Select value={feature} onValueChange={(value) => setFeature(value as AiFeature | 'all')}>
              <SelectTrigger className="w-52" aria-label="Filter by feature">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All features</SelectItem>
                {AI_FEATURES.map((key) => (
                  <SelectItem key={key} value={key}>
                    {AI_FEATURE_LABELS[key]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardHeader>
          <CardContent>
            {requests.isLoading ? (
              <Skeleton className="h-32 w-full" />
            ) : !requests.data?.items.length ? (
              <EmptyState icon={Sparkles} title="No AI requests yet" description="They appear here as people use AI features." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Feature</TableHead>
                    <TableHead>By</TableHead>
                    <TableHead>Answered by</TableHead>
                    <TableHead className="text-right">Credits</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {requests.data.items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="whitespace-nowrap text-sm">{new Date(item.createdAt).toLocaleString()}</TableCell>
                      <TableCell>{AI_FEATURE_LABELS[item.feature] ?? item.feature}</TableCell>
                      <TableCell className="text-sm">{item.user?.name ?? 'System'}</TableCell>
                      <TableCell>
                        {item.mode === 'ai' ? (
                          <Badge variant="secondary">{item.model ?? item.provider}</Badge>
                        ) : (
                          <Badge variant="outline" title={item.error ?? undefined}>
                            Offline{item.status === 'error' ? ' (model failed)' : ''}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{item.credits}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
