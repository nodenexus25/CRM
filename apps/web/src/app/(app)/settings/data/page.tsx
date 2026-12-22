'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Archive, Download, FileClock, Lock, ScrollText, Trash2, UserX } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { DataExportItem, ErasureRecordItem, WorkspaceDeletionStatus } from '@talentflow/types';
import { formatDate } from '@talentflow/ui';

import { PasswordInput } from '@/components/auth/password-input';
import { PageHeader } from '@/components/shell/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { ApiError, describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const STATUS: Record<DataExportItem['status'], { label: string; variant: BadgeProps['variant'] }> = {
  QUEUED: { label: 'Queued', variant: 'muted' },
  RUNNING: { label: 'Preparing', variant: 'info' },
  READY: { label: 'Ready', variant: 'success' },
  FAILED: { label: 'Failed', variant: 'destructive' },
  EXPIRED: { label: 'Expired', variant: 'muted' },
};

function formatBytes(bytes: number | null): string {
  if (!bytes) return '—';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Data & privacy: take everything out, prove erasures, export the audit trail, delete the workspace. */
export default function DataPrivacyPage() {
  const { has } = useSession();
  const canExport = has('tenant:manage_settings');
  const canAudit = has('audit:read');
  const canDelete = has('tenant:delete');

  if (!canExport && !canAudit && !canDelete) {
    return <EmptyState icon={Lock} title="Admins only" description="Ask a workspace admin for an export of your data." />;
  }

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <PageHeader
        title="Data & privacy"
        description="Your data is yours: export all of it at any time, and delete the workspace when you leave."
      />
      {canExport ? <WorkspaceExportCard /> : null}
      {canAudit ? <AuditExportCard /> : null}
      {canAudit ? <ErasuresCard /> : null}
      {canDelete ? <DeletionCard /> : null}
    </div>
  );
}

function WorkspaceExportCard() {
  const queryClient = useQueryClient();
  const exports = useQuery({
    queryKey: queryKeys.compliance.exports,
    queryFn: () => api.get<DataExportItem[]>('/compliance/exports'),
    refetchInterval: (query) =>
      query.state.data?.some((item) => item.status === 'QUEUED' || item.status === 'RUNNING') ? 3000 : false,
  });
  const request = useMutation({
    mutationFn: () => api.post<DataExportItem>('/compliance/exports'),
    onSuccess: () => {
      toast.success('Export started — we will email you when it is ready');
      void queryClient.invalidateQueries({ queryKey: queryKeys.compliance.exports });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });
  const download = useMutation({
    mutationFn: (id: string) => api.get<{ url: string }>(`/compliance/exports/${id}/download`),
    onSuccess: ({ url }) => window.open(url, '_blank', 'noopener'),
    onError: (error) => toast.error(describeApiError(error)),
  });

  const busy = exports.data?.some((item) => item.kind === 'WORKSPACE' && (item.status === 'QUEUED' || item.status === 'RUNNING'));

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2">
            <Archive className="size-4 text-muted-foreground" aria-hidden="true" />
            Export everything
          </CardTitle>
          <CardDescription>
            One zip with every record as CSV and JSON, plus resumes and attachments. Links last 7 days.
          </CardDescription>
        </div>
        <Button onClick={() => request.mutate()} loading={request.isPending} disabled={busy}>
          <Download className="size-4" aria-hidden="true" />
          {busy ? 'Preparing…' : 'Export workspace'}
        </Button>
      </CardHeader>
      <CardContent>
        {exports.data?.length ? (
          <ul className="divide-y text-sm" data-testid="exports">
            {exports.data.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-4 py-2.5">
                <div>
                  <p className="font-medium">
                    {item.kind === 'WORKSPACE' ? 'Full workspace' : 'Candidate data (access request)'}{' '}
                    <Badge variant={STATUS[item.status].variant}>{STATUS[item.status].label}</Badge>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDate(item.createdAt, 'DD MMM YYYY, HH:mm')} · {formatBytes(item.sizeBytes)}
                    {item.expiresAt && item.status === 'READY' ? ` · until ${formatDate(item.expiresAt, 'DD MMM')}` : ''}
                    {item.error ? ` · ${item.error}` : ''}
                  </p>
                </div>
                {item.status === 'READY' ? (
                  <Button variant="outline" size="sm" onClick={() => download.mutate(item.id)}>
                    Download
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No exports yet.</p>
        )}
      </CardContent>
    </Card>
  );
}

function AuditExportCard() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const exportAudit = useMutation({
    mutationFn: () =>
      api.post<{ url: string; rows: number; truncated: boolean }>('/compliance/audit-log/export', undefined, {
        query: { from: from || undefined, to: to ? `${to}T23:59:59.999Z` : undefined },
      }),
    onSuccess: (result) => {
      toast.success(`${result.rows} entries exported${result.truncated ? ' (narrow the dates for the rest)' : ''}`);
      window.open(result.url, '_blank', 'noopener');
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ScrollText className="size-4 text-muted-foreground" aria-hidden="true" />
          Audit log
        </CardTitle>
        <CardDescription>Every sign-in, change and export, as CSV for your auditor or SIEM.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="audit-from">From</Label>
          <Input id="audit-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="audit-to">To</Label>
          <Input id="audit-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <Button variant="outline" onClick={() => exportAudit.mutate()} loading={exportAudit.isPending}>
          <FileClock className="size-4" aria-hidden="true" />
          Download CSV
        </Button>
      </CardContent>
    </Card>
  );
}

function ErasuresCard() {
  const erasures = useQuery({
    queryKey: queryKeys.compliance.erasures,
    queryFn: () => api.get<ErasureRecordItem[]>('/compliance/erasures'),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <UserX className="size-4 text-muted-foreground" aria-hidden="true" />
          Erasure records
        </CardTitle>
        <CardDescription>
          Proof that a person’s data was erased — when, why and by whom — without keeping the data. Erase a candidate from
          their profile.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {erasures.data?.length ? (
          <ul className="divide-y text-sm">
            {erasures.data.map((record) => (
              <li key={record.id} className="py-2.5">
                <p className="font-medium">
                  {formatDate(record.erasedAt, 'DD MMM YYYY')} · <Badge variant="muted">{record.source}</Badge>
                </p>
                <p className="text-xs text-muted-foreground">{record.reason}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No candidates have been erased.</p>
        )}
      </CardContent>
    </Card>
  );
}

function DeletionCard() {
  const { tenant } = useSession();
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: queryKeys.compliance.deletion,
    queryFn: () => api.get<WorkspaceDeletionStatus>('/compliance/deletion'),
  });
  const [open, setOpen] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const request = useMutation({
    mutationFn: () => api.post<WorkspaceDeletionStatus>('/compliance/deletion', { confirmName, password, reason: reason || undefined }),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKeys.compliance.deletion, result);
      setOpen(false);
      setPassword('');
      toast.success('Deletion scheduled. Every admin has been emailed.');
    },
    onError: (error) => {
      if (error instanceof ApiError && error.issues.length) {
        setErrors(Object.fromEntries(error.issues.map((issue) => [issue.path, issue.message])));
      } else {
        toast.error(describeApiError(error));
      }
    },
  });
  const cancel = useMutation({
    mutationFn: () => api.delete<WorkspaceDeletionStatus>('/compliance/deletion'),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKeys.compliance.deletion, result);
      toast.success('Deletion canceled — nothing was deleted');
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const pending = status.data?.pending;
  const days = status.data?.coolingDays ?? 14;

  return (
    <Card className="border-destructive/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-destructive">
          <Trash2 className="size-4" aria-hidden="true" />
          Delete this workspace
        </CardTitle>
        <CardDescription>
          Everything is permanently deleted {days} days after you ask — any admin can cancel until then. Tax invoices are
          kept as the law requires. You receive a deletion certificate.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {pending ? (
          <Alert variant="destructive" data-testid="deletion-pending">
            <AlertTriangle aria-hidden="true" />
            <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>
                Scheduled for deletion on <strong>{formatDate(pending.scheduledFor, 'DD MMM YYYY')}</strong> (asked by{' '}
                {pending.requestedBy}).
              </span>
              <Button variant="outline" size="sm" loading={cancel.isPending} onClick={() => cancel.mutate()}>
                Cancel deletion
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <Button variant="destructive" onClick={() => setOpen(true)}>
            Delete workspace…
          </Button>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {tenant?.name}?</DialogTitle>
            <DialogDescription>
              Candidates, jobs, clients, files and settings will be permanently deleted in {days} days. Export first if you
              need a copy.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="delete-name">
                Type <strong>{tenant?.name}</strong> to confirm
              </Label>
              <Input id="delete-name" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} autoComplete="off" />
              {errors.confirmName ? <p className="text-xs text-destructive">{errors.confirmName}</p> : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="delete-password">Your password</Label>
              <PasswordInput id="delete-password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              {errors.password ? <p className="text-xs text-destructive">{errors.password}</p> : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="delete-reason">Why are you leaving? (optional)</Label>
              <Textarea id="delete-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Keep workspace
            </Button>
            <Button
              variant="destructive"
              loading={request.isPending}
              disabled={confirmName.trim() !== tenant?.name.trim() || !password}
              onClick={() => {
                setErrors({});
                request.mutate();
              }}
            >
              Schedule deletion
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
