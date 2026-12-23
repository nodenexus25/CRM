'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Inbox, Search } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  LEAD_KINDS,
  LEAD_STATUSES,
  LEAD_STATUS_LABELS,
  type LeadItem,
  type LeadKind,
  type LeadStatus,
  type Paginated,
} from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { dateTime, QueryState } from './console-ui';

const KIND_LABELS: Record<LeadKind, string> = { DEMO: 'Demo', SALES: 'Sales', MIGRATION: 'Migration' };

function statusVariant(status: LeadStatus): 'info' | 'warning' | 'success' | 'muted' | 'destructive' {
  if (status === 'NEW') return 'info';
  if (status === 'CONTACTED') return 'warning';
  if (status === 'QUALIFIED' || status === 'CONVERTED') return 'success';
  return 'muted';
}

/** Super admin console → Leads: demo and sales requests from the marketing site. */
export function LeadsConsole() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<LeadStatus | 'ALL'>('ALL');
  const [kind, setKind] = useState<LeadKind | 'ALL'>('ALL');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const params = {
    q: search || undefined,
    status: status === 'ALL' ? undefined : status,
    kind: kind === 'ALL' ? undefined : kind,
    page,
    pageSize: 25,
  };

  const leads = useQuery({
    queryKey: queryKeys.admin.leads(params),
    queryFn: () => api.get<Paginated<LeadItem>>('/admin/leads', { query: params }),
  });
  const data = leads.data;
  const open = data?.items.find((lead) => lead.id === openId) ?? null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Leads"
        description="Demo, sales and migration requests from the marketing site. Sales is emailed for each one; track it here."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Leads' }]}
      />

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(q.trim());
          setPage(1);
        }}
      >
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden="true" />
          <Input value={q} onChange={(event) => setQ(event.target.value)} placeholder="Name, agency or email" aria-label="Search leads" className="pl-8" />
        </div>
        <Select value={status} onValueChange={(value) => { setStatus(value as LeadStatus | 'ALL'); setPage(1); }}>
          <SelectTrigger className="w-40" aria-label="Status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All statuses</SelectItem>
            {LEAD_STATUSES.map((value) => (
              <SelectItem key={value} value={value}>
                {LEAD_STATUS_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={kind} onValueChange={(value) => { setKind(value as LeadKind | 'ALL'); setPage(1); }}>
          <SelectTrigger className="w-36" aria-label="Kind">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All kinds</SelectItem>
            {LEAD_KINDS.map((value) => (
              <SelectItem key={value} value={value}>
                {KIND_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="submit" variant="outline">Search</Button>
      </form>

      <QueryState isPending={leads.isPending} error={leads.error}>
        {!data || data.items.length === 0 ? (
          <EmptyState icon={Inbox} title="No leads yet" description="Requests from the demo form on the marketing site land here." />
        ) : (
          <>
            <div className="rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Received</TableHead>
                    <TableHead>Agency</TableHead>
                    <TableHead>Contact</TableHead>
                    <TableHead>Kind</TableHead>
                    <TableHead>Team</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((lead) => (
                    <TableRow key={lead.id}>
                      <TableCell className="whitespace-nowrap text-muted-foreground">{dateTime.format(new Date(lead.createdAt))}</TableCell>
                      <TableCell>
                        <button type="button" className="font-medium text-primary hover:underline" onClick={() => setOpenId(lead.id)}>
                          {lead.company}
                        </button>
                        {lead.country ? <p className="text-xs text-muted-foreground">{lead.country}</p> : null}
                      </TableCell>
                      <TableCell>
                        {lead.name}
                        <p className="text-xs text-muted-foreground">{lead.email}</p>
                      </TableCell>
                      <TableCell>{KIND_LABELS[lead.kind]}</TableCell>
                      <TableCell className="tabular-nums">{lead.teamSize}</TableCell>
                      <TableCell className="text-muted-foreground">{lead.utm?.source ?? (lead.page ? lead.page : '—')}</TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(lead.status)}>{LEAD_STATUS_LABELS[lead.status]}</Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {data.meta.pageCount > 1 ? (
              <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
                <span>
                  Page {data.meta.page} of {data.meta.pageCount} · {data.meta.total} leads
                </span>
                <Button size="sm" variant="outline" disabled={!data.meta.hasPrevious} onClick={() => setPage(page - 1)}>
                  Previous
                </Button>
                <Button size="sm" variant="outline" disabled={!data.meta.hasNext} onClick={() => setPage(page + 1)}>
                  Next
                </Button>
              </div>
            ) : null}
          </>
        )}
      </QueryState>

      <Sheet open={Boolean(open)} onOpenChange={(next) => (next ? null : setOpenId(null))}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">{open ? <LeadDetail key={open.id} lead={open} /> : null}</SheetContent>
      </Sheet>
    </div>
  );
}

function LeadDetail({ lead }: { lead: LeadItem }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<LeadStatus>(lead.status);
  const [notes, setNotes] = useState(lead.notes ?? '');
  const save = useMutation({
    mutationFn: () => api.patch<LeadItem>(`/admin/leads/${lead.id}`, { status, notes: notes.trim() || null }),
    onSuccess: () => {
      toast.success('Lead updated');
      void queryClient.invalidateQueries({ queryKey: queryKeys.admin.leadsAll });
    },
  });

  const rows: Array<[string, string | null]> = [
    ['Email', lead.email],
    ['Phone', lead.phone],
    ['Country', lead.country],
    ['Team size', lead.teamSize],
    ['Moving from', lead.currentSystem],
    ['Product news', lead.marketingConsent ? 'Opted in' : 'Not opted in'],
    ['Sent from', lead.page],
    ['Campaign', lead.utm ? Object.entries(lead.utm).map(([key, value]) => `${key}=${value}`).join(' · ') : null],
  ];

  return (
    <div className="space-y-5">
      <SheetHeader>
        <SheetTitle>{lead.company}</SheetTitle>
        <SheetDescription>
          {KIND_LABELS[lead.kind]} from {lead.name} · {dateTime.format(new Date(lead.createdAt))}
        </SheetDescription>
      </SheetHeader>
      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-sm">
        {rows
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
      </dl>
      {lead.message ? <p className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">{lead.message}</p> : null}
      <Button asChild variant="outline" size="sm">
        <a href={`mailto:${lead.email}?subject=${encodeURIComponent('Your TalentFlow demo')}`}>Email {lead.name.split(' ')[0]}</a>
      </Button>
      <form
        className="space-y-3 border-t pt-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="lead-status">Status</Label>
          <Select value={status} onValueChange={(value) => setStatus(value as LeadStatus)}>
            <SelectTrigger id="lead-status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LEAD_STATUSES.map((value) => (
                <SelectItem key={value} value={value}>
                  {LEAD_STATUS_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lead-notes">Notes (staff only)</Label>
          <Textarea id="lead-notes" rows={4} value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={5000} />
        </div>
        <Button type="submit" loading={save.isPending}>
          Save
        </Button>
      </form>
    </div>
  );
}
