'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MailX, Search, ShieldOff, Trash2 } from 'lucide-react';
import { useDeferredValue, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import {
  EMAIL_OPT_OUT_SOURCES,
  type EmailOptOutItem,
  type EmailOptOutSource,
  type Paginated,
} from '@talentflow/types';
import { formatDate } from '@talentflow/ui';

import { PageHeader } from '@/components/shell/page-header';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DialogTrigger } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const PAGE_SIZE = 25;

const SOURCE_LABELS: Record<EmailOptOutSource, string> = {
  UNSUBSCRIBE: 'Unsubscribed',
  BOUNCE: 'Bounced',
  MANUAL: 'Added manually',
};

const SOURCE_VARIANT: Record<EmailOptOutSource, BadgeProps['variant']> = {
  UNSUBSCRIBE: 'info',
  BOUNCE: 'destructive',
  MANUAL: 'muted',
};

/**
 * Addresses this workspace will not email: people who unsubscribed, hard
 * bounces and complaints, and manual suppressions. Sending to any of them is
 * refused before the message is queued.
 */
export default function EmailOptOutsPage() {
  const { has, tenant } = useSession();
  const queryClient = useQueryClient();
  const canRead = has('email:send');
  const canRemove = has('tenant:manage_settings');

  const [source, setSource] = useState<'all' | EmailOptOutSource>('all');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const deferredTerm = useDeferredValue(term.trim());
  const query = {
    page,
    pageSize: PAGE_SIZE,
    ...(source === 'all' ? {} : { source }),
    ...(deferredTerm ? { q: deferredTerm } : {}),
  };

  const optOuts = useQuery({
    queryKey: queryKeys.emailOptOuts.list(query),
    queryFn: () => api.get<Paginated<EmailOptOutItem>>('/email/opt-outs', { query }),
    enabled: canRead,
  });

  const add = useMutation({
    mutationFn: () => api.post<{ added: number }>('/email/opt-outs', { email, reason: reason || undefined }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.emailOptOuts.all });
      toast.success(result.added ? 'Address suppressed' : 'That address was already suppressed');
      setEmail('');
      setReason('');
      setError(null);
    },
    onError: (failure: unknown) => setError(describeApiError(failure)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.delete<{ deleted: true }>(`/email/opt-outs/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.emailOptOuts.all });
      toast.success('Suppression removed');
    },
    onError: (failure: unknown) => toast.error(describeApiError(failure)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    add.mutate();
  }

  if (!canRead) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <PageHeader title="Email suppressions" description="Addresses this workspace will not email." />
        <EmptyState icon={ShieldOff} title="You do not have access to email" description="Ask an administrator for email access." />
      </div>
    );
  }

  const columns: DataTableColumn<EmailOptOutItem>[] = [
    { id: 'email', header: 'Address', cell: (row) => <span className="text-sm">{row.email}</span> },
    {
      id: 'source',
      header: 'Why',
      cell: (row) => <Badge variant={SOURCE_VARIANT[row.source]}>{SOURCE_LABELS[row.source]}</Badge>,
    },
    {
      id: 'reason',
      header: 'Detail',
      className: 'hidden md:table-cell',
      headClassName: 'hidden md:table-cell',
      cell: (row) => <span className="text-xs text-muted-foreground">{row.reason ?? '—'}</span>,
    },
    {
      id: 'createdAt',
      header: 'Since',
      cell: (row) => (
        <span className="whitespace-nowrap text-xs">{formatDate(row.createdAt, 'DD MMM YYYY', tenant?.timezone)}</span>
      ),
    },
    ...(canRemove
      ? [
          {
            id: 'actions',
            header: <span className="sr-only">Actions</span>,
            cell: (row: EmailOptOutItem) => (
              <div className="flex justify-end">
                <ConfirmDialog
                  destructive
                  title="Allow email to this address again?"
                  description={
                    row.source === 'UNSUBSCRIBE'
                      ? 'This person asked not to be emailed. Only remove it if they have opted back in.'
                      : 'Messages to this address will be sent again.'
                  }
                  confirmLabel="Remove suppression"
                  trigger={
                    <DialogTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`Remove suppression for ${row.email}`}>
                        <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                      </Button>
                    </DialogTrigger>
                  }
                  onConfirm={() => remove.mutateAsync(row.id).then(() => undefined)}
                />
              </div>
            ),
          },
        ]
      : []),
  ];

  const meta = optOuts.data?.meta;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <PageHeader
        title="Email suppressions"
        description="Addresses that unsubscribed, bounced or were blocked by hand. Email to them is refused."
      />

      <Card>
        <CardHeader>
          <CardTitle>Suppress an address</CardTitle>
          <CardDescription>For someone who asked by phone or in person not to be emailed.</CardDescription>
        </CardHeader>
        <CardContent>
          <form noValidate onSubmit={submit} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
            <div className="space-y-1.5">
              <Label htmlFor="opt-email">Email address</Label>
              <Input
                id="opt-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'opt-error' : undefined}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="opt-reason">Reason (optional)</Label>
              <Input id="opt-reason" value={reason} maxLength={400} onChange={(event) => setReason(event.target.value)} />
            </div>
            <Button type="submit" loading={add.isPending}>
              Suppress
            </Button>
          </form>
          {error ? (
            <p id="opt-error" role="alert" className="mt-2 text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative sm:w-72">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={term}
            onChange={(event) => {
              setTerm(event.target.value);
              setPage(1);
            }}
            placeholder="Search addresses"
            aria-label="Search suppressed addresses"
            className="pl-9"
          />
        </div>
        <Select
          value={source}
          onValueChange={(value) => {
            setSource(value as 'all' | EmailOptOutSource);
            setPage(1);
          }}
        >
          <SelectTrigger className="sm:w-48" aria-label="Filter by reason">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All reasons</SelectItem>
            {EMAIL_OPT_OUT_SOURCES.map((value) => (
              <SelectItem key={value} value={value}>
                {SOURCE_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <DataTable
        columns={columns}
        rows={optOuts.data?.items ?? []}
        getRowId={(row) => row.id}
        isPending={optOuts.isPending}
        isError={optOuts.isError}
        error={optOuts.error}
        onRetry={() => void optOuts.refetch()}
        empty={
          <EmptyState
            icon={MailX}
            title="No suppressed addresses"
            description="Unsubscribes and hard bounces appear here automatically."
          />
        }
      />

      {meta && meta.total > PAGE_SIZE ? (
        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" size="sm" disabled={!meta.hasPrevious} onClick={() => setPage((value) => value - 1)}>
            Previous
          </Button>
          <span className="text-xs text-muted-foreground">
            Page {meta.page} of {meta.pageCount}
          </span>
          <Button variant="outline" size="sm" disabled={!meta.hasNext} onClick={() => setPage((value) => value + 1)}>
            Next
          </Button>
        </div>
      ) : null}
    </div>
  );
}
