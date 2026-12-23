'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Inbox, MessageSquare, Truck } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  SUPPORT_TICKET_CATEGORY_LABELS,
  SUPPORT_TICKET_STATUS_LABELS,
  type SupportTicketDetail,
  type SupportTicketItem,
} from '@talentflow/types';

import { MigrationRequestDialog } from '@/components/onboarding/migration-request-dialog';
import { SupportDialog } from '@/components/onboarding/support-dialog';
import { TicketThread } from '@/components/onboarding/ticket-thread';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

/**
 * Requests this workspace has sent to the TalentFlow team. A row opens the
 * conversation; `?ticket=<id>` (the link in our reply emails) opens it directly.
 */
export function SupportRequests() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const openId = searchParams.get('ticket');
  const setOpenId = (id: string | null) =>
    router.replace(id ? `${pathname}?ticket=${encodeURIComponent(id)}` : pathname, { scroll: false });
  const [supportOpen, setSupportOpen] = useState(false);
  const tickets = useQuery({
    queryKey: queryKeys.support.tickets,
    queryFn: () => api.get<SupportTicketItem[]>('/support/tickets'),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Support requests"
        description="Questions, problems and migration requests from your workspace. We reply by email and here."
        actions={
          <div className="flex gap-2">
            <MigrationRequestDialog
              trigger={
                <Button variant="outline">
                  <Truck className="size-4" aria-hidden="true" /> Assisted migration
                </Button>
              }
            />
            <Button onClick={() => setSupportOpen(true)}>
              <MessageSquare className="size-4" aria-hidden="true" /> Contact support
            </Button>
          </div>
        }
      />

      <Card>
        <CardContent className="p-0">
          {tickets.isPending ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : !tickets.data?.length ? (
            <EmptyState
              icon={Inbox}
              title="No requests yet"
              description="Anything you send from Help → Contact support or Report a problem shows up here."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Reference</TableHead>
                  <TableHead>Subject</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Opened</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tickets.data.map((ticket) => (
                  <TableRow key={ticket.id}>
                    <TableCell className="font-mono text-xs">{ticket.reference}</TableCell>
                    <TableCell>
                      <button
                        type="button"
                        className="text-left font-medium text-primary hover:underline"
                        onClick={() => setOpenId(ticket.id)}
                      >
                        {ticket.subject}
                      </button>
                      {ticket.createdBy ? (
                        <span className="block text-xs text-muted-foreground">by {ticket.createdBy.name}</span>
                      ) : null}
                    </TableCell>
                    <TableCell>{SUPPORT_TICKET_CATEGORY_LABELS[ticket.category]}</TableCell>
                    <TableCell>
                      <Badge variant={ticket.status === 'RESOLVED' || ticket.status === 'CLOSED' ? 'secondary' : 'default'}>
                        {SUPPORT_TICKET_STATUS_LABELS[ticket.status]}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {new Date(ticket.createdAt).toLocaleDateString()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <SupportDialog open={supportOpen} onOpenChange={setSupportOpen} />

      <Sheet
        open={Boolean(openId)}
        onOpenChange={(next) => {
          if (!next) setOpenId(null);
        }}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {openId ? <RequestDetail key={openId} id={openId} /> : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function RequestDetail({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState('');
  const ticket = useQuery({
    queryKey: queryKeys.support.ticket(id),
    queryFn: () => api.get<SupportTicketDetail>(`/support/tickets/${id}`),
  });
  const reply = useMutation({
    mutationFn: () => api.post<SupportTicketDetail>(`/support/tickets/${id}/messages`, { body }),
    onSuccess: (detail) => {
      toast.success('Reply sent');
      setBody('');
      queryClient.setQueryData(queryKeys.support.ticket(id), detail);
      void queryClient.invalidateQueries({ queryKey: queryKeys.support.tickets });
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Could not send your reply'),
  });

  if (ticket.isPending) return <Skeleton className="h-48 w-full" />;
  if (!ticket.data) {
    return <p className="text-sm text-muted-foreground">This request could not be loaded.</p>;
  }
  const closed = ticket.data.status === 'CLOSED';
  return (
    <div className="space-y-5">
      <SheetHeader>
        <SheetTitle>
          {ticket.data.reference} · {ticket.data.subject}
        </SheetTitle>
        <SheetDescription>
          {SUPPORT_TICKET_CATEGORY_LABELS[ticket.data.category]} · {SUPPORT_TICKET_STATUS_LABELS[ticket.data.status]}
        </SheetDescription>
      </SheetHeader>
      <TicketThread ticket={ticket.data} messages={ticket.data.messages} />
      {closed ? (
        <p className="text-sm text-muted-foreground">
          This request is closed. Open a new one from Help → Contact support if you need us again.
        </p>
      ) : (
        <form
          className="space-y-2 border-t pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            reply.mutate();
          }}
        >
          <Label htmlFor="request-reply">Reply</Label>
          <Textarea id="request-reply" rows={4} value={body} onChange={(event) => setBody(event.target.value)} />
          <div className="flex justify-end">
            <Button type="submit" disabled={reply.isPending || body.trim().length < 2}>
              Send reply
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
