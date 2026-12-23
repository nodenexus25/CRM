'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LifeBuoy, Search } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  SUPPORT_TICKET_CATEGORY_LABELS,
  SUPPORT_TICKET_STATUS_LABELS,
  supportTicketCategorySchema,
  supportTicketStatusSchema,
  type AdminSupportReplyInput,
  type AdminSupportTicketDetail,
  type AdminSupportTicketItem,
  type Paginated,
  type SupportTicketCategory,
  type SupportTicketStatus,
} from '@talentflow/types';

import { TicketThread } from '@/components/onboarding/ticket-thread';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

import { dateTime, QueryState } from './console-ui';

type StateFilter = 'active' | 'closed' | 'all';

export function ticketStatusVariant(status: SupportTicketStatus): 'info' | 'warning' | 'success' | 'muted' {
  if (status === 'OPEN') return 'info';
  if (status === 'IN_PROGRESS' || status === 'WAITING_ON_CUSTOMER') return 'warning';
  if (status === 'RESOLVED') return 'success';
  return 'muted';
}

/** Super admin console → Support: every workspace's requests, threads and replies. */
export function SupportConsole() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [state, setState] = useState<StateFilter>('active');
  const [category, setCategory] = useState<SupportTicketCategory | 'ALL'>('ALL');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const params = {
    q: search || undefined,
    state: state === 'all' ? undefined : state,
    category: category === 'ALL' ? undefined : category,
    page,
    pageSize: 25,
  };

  const tickets = useQuery({
    queryKey: queryKeys.admin.supportTickets(params),
    queryFn: () => api.get<Paginated<AdminSupportTicketItem>>('/admin/support/tickets', { query: params }),
  });
  const data = tickets.data;
  const waiting = data?.items.filter((ticket) => ticket.awaitingStaff).length ?? 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Support"
        description="Requests from every workspace. Replies are emailed to the requester and appear in their app; internal notes stay here."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Support' }]}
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
          <Input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="TF-000123, subject, email or workspace"
            aria-label="Search support requests"
            className="pl-8"
          />
        </div>
        <Select
          value={state}
          onValueChange={(value) => {
            setState(value as StateFilter);
            setPage(1);
          }}
        >
          <SelectTrigger className="w-40" aria-label="State">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Open</SelectItem>
            <SelectItem value="closed">Resolved / closed</SelectItem>
            <SelectItem value="all">All</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={category}
          onValueChange={(value) => {
            setCategory(value as SupportTicketCategory | 'ALL');
            setPage(1);
          }}
        >
          <SelectTrigger className="w-48" aria-label="Type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All types</SelectItem>
            {supportTicketCategorySchema.options.map((value) => (
              <SelectItem key={value} value={value}>
                {SUPPORT_TICKET_CATEGORY_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="submit" variant="outline">
          Search
        </Button>
        {state === 'active' && waiting ? (
          <span className="text-sm text-muted-foreground" data-testid="awaiting-staff">
            {waiting} waiting on us on this page
          </span>
        ) : null}
      </form>

      <QueryState isPending={tickets.isPending} error={tickets.error}>
        {!data || data.items.length === 0 ? (
          <EmptyState icon={LifeBuoy} title="Nothing here" description="Requests from Help → Contact support, Report a problem and assisted migration land here." />
        ) : (
          <>
            <div className="rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Reference</TableHead>
                    <TableHead>Subject</TableHead>
                    <TableHead>Workspace</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Last activity</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((ticket) => (
                    <TableRow key={ticket.id}>
                      <TableCell className="font-mono text-xs">{ticket.reference}</TableCell>
                      <TableCell>
                        <button type="button" className="text-left font-medium text-primary hover:underline" onClick={() => setOpenId(ticket.id)}>
                          {ticket.subject}
                        </button>
                        <p className="text-xs text-muted-foreground">
                          {ticket.contactEmail}
                          {ticket.awaitingStaff ? <span className="ml-2 font-medium text-warning">· waiting on us</span> : null}
                        </p>
                      </TableCell>
                      <TableCell>{ticket.tenant.name}</TableCell>
                      <TableCell>{SUPPORT_TICKET_CATEGORY_LABELS[ticket.category]}</TableCell>
                      <TableCell>
                        <Badge variant={ticketStatusVariant(ticket.status)}>{SUPPORT_TICKET_STATUS_LABELS[ticket.status]}</Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">{dateTime.format(new Date(ticket.updatedAt))}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {data.meta.pageCount > 1 ? (
              <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
                <span>
                  Page {data.meta.page} of {data.meta.pageCount} · {data.meta.total} requests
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

      <Sheet
        open={Boolean(openId)}
        onOpenChange={(next) => {
          if (!next) setOpenId(null);
        }}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">{openId ? <TicketDetail key={openId} id={openId} /> : null}</SheetContent>
      </Sheet>
    </div>
  );
}

function TicketDetail({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const [nextStatus, setNextStatus] = useState<SupportTicketStatus | 'AUTO'>('AUTO');

  const ticket = useQuery({
    queryKey: queryKeys.admin.supportTicket(id),
    queryFn: () => api.get<AdminSupportTicketDetail>(`/admin/support/tickets/${id}`),
  });

  const refresh = (detail: AdminSupportTicketDetail) => {
    queryClient.setQueryData(queryKeys.admin.supportTicket(id), detail);
    void queryClient.invalidateQueries({ queryKey: queryKeys.admin.supportAll });
  };

  const reply = useMutation({
    mutationFn: () => {
      const payload: AdminSupportReplyInput = { body, internal, ...(nextStatus === 'AUTO' ? {} : { status: nextStatus }) };
      return api.post<AdminSupportTicketDetail>(`/admin/support/tickets/${id}/messages`, payload);
    },
    onSuccess: (detail) => {
      toast.success(internal ? 'Note added' : `Reply sent to ${detail.contactEmail}`);
      setBody('');
      setNextStatus('AUTO');
      refresh(detail);
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Could not send'),
  });
  const setStatus = useMutation({
    mutationFn: (status: SupportTicketStatus) => api.patch<AdminSupportTicketDetail>(`/admin/support/tickets/${id}`, { status }),
    onSuccess: (detail) => {
      toast.success(`Marked ${SUPPORT_TICKET_STATUS_LABELS[detail.status].toLowerCase()}`);
      refresh(detail);
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Could not change the status'),
  });

  return (
    <QueryState isPending={ticket.isPending} error={ticket.error}>
      {ticket.data ? (
        <div className="space-y-5">
          <SheetHeader>
            <SheetTitle>
              {ticket.data.reference} · {ticket.data.subject}
            </SheetTitle>
            <SheetDescription>
              {SUPPORT_TICKET_CATEGORY_LABELS[ticket.data.category]} from {ticket.data.contactEmail} in {ticket.data.tenant.name} ({ticket.data.tenant.slug})
            </SheetDescription>
          </SheetHeader>

          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="ticket-status" className="text-sm">
              Status
            </Label>
            <Select value={ticket.data.status} onValueChange={(value) => setStatus.mutate(value as SupportTicketStatus)}>
              <SelectTrigger id="ticket-status" className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {supportTicketStatusSchema.options.map((value) => (
                  <SelectItem key={value} value={value}>
                    {SUPPORT_TICKET_STATUS_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Diagnostics details={ticket.data.details} />
          <TicketThread ticket={ticket.data} messages={ticket.data.messages} />

          <form
            className="space-y-3 border-t pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              reply.mutate();
            }}
          >
            <Label htmlFor="ticket-reply">{internal ? 'Internal note' : `Reply to ${ticket.data.contactEmail}`}</Label>
            <Textarea id="ticket-reply" rows={6} value={body} onChange={(event) => setBody(event.target.value)} />
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={internal} onCheckedChange={(value) => setInternal(value === true)} aria-label="Internal note" />
                Internal note (not sent)
              </label>
              <Select value={nextStatus} onValueChange={(value) => setNextStatus(value as SupportTicketStatus | 'AUTO')}>
                <SelectTrigger className="w-56" aria-label="Status after sending">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="AUTO">{internal ? 'Keep the status' : 'Then: waiting on them'}</SelectItem>
                  {supportTicketStatusSchema.options.map((value) => (
                    <SelectItem key={value} value={value}>
                      Then: {SUPPORT_TICKET_STATUS_LABELS[value].toLowerCase()}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button type="submit" disabled={reply.isPending || body.trim().length < 2} className="ml-auto">
                {internal ? 'Add note' : 'Send reply'}
              </Button>
            </div>
          </form>
        </div>
      ) : null}
    </QueryState>
  );
}

const DIAGNOSTIC_LABELS: Record<string, string> = {
  pageUrl: 'Page',
  userAgent: 'Browser',
  appVersion: 'App version',
  requestId: 'Request id',
  lastError: 'Last error',
  errorDigest: 'Error digest',
  source: 'Moving from',
  otherSource: 'Other system',
  approxCandidates: 'Candidates',
  approxClients: 'Clients',
  approxJobs: 'Jobs',
  includesResumes: 'Résumés',
  preferredStart: 'Preferred start',
};

function Diagnostics({ details }: { details: Record<string, unknown> }) {
  const rows = Object.entries(details).filter(([, value]) => value !== undefined && value !== null && value !== '');
  if (!rows.length) return null;
  return (
    <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1.5 rounded-md bg-muted/50 p-3 text-xs">
      {rows.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-muted-foreground">{DIAGNOSTIC_LABELS[key] ?? key}</dt>
          <dd className="break-all font-mono">{typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
