'use client';

import { useQuery } from '@tanstack/react-query';
import { Inbox, MessageSquare, Truck } from 'lucide-react';
import { useState } from 'react';

import {
  SUPPORT_TICKET_CATEGORY_LABELS,
  SUPPORT_TICKET_STATUS_LABELS,
  type SupportTicketItem,
} from '@talentflow/types';

import { MigrationRequestDialog } from '@/components/onboarding/migration-request-dialog';
import { SupportDialog } from '@/components/onboarding/support-dialog';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

/** Requests this workspace has sent to the TalentFlow team. */
export function SupportRequests() {
  const [supportOpen, setSupportOpen] = useState(false);
  const tickets = useQuery({
    queryKey: queryKeys.support.tickets,
    queryFn: () => api.get<SupportTicketItem[]>('/support/tickets'),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Support requests"
        description="Questions, problems and migration requests from your workspace. Replies arrive by email."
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
              description="Anything you send from Help → Contact support shows up here."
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
                      <span className="font-medium">{ticket.subject}</span>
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
    </div>
  );
}
