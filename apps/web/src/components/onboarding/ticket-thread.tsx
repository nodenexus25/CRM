'use client';

import { Lock } from 'lucide-react';

import type { SupportTicketItem, SupportTicketMessageItem } from '@talentflow/types';

import { cn } from '@talentflow/ui';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * A support conversation: the original request, then every reply in order.
 * Used by the workspace's "Your requests" page and by the console (which also
 * passes internal notes; the workspace never receives them).
 */
export function TicketThread({ ticket, messages }: { ticket: SupportTicketItem; messages: SupportTicketMessageItem[] }) {
  const original: SupportTicketMessageItem = {
    id: 'original',
    authorType: 'CUSTOMER',
    authorName: ticket.createdBy?.name ?? ticket.contactEmail,
    body: ticket.body || '(no details)',
    internal: false,
    createdAt: ticket.createdAt,
  };
  return (
    <ol className="space-y-3" aria-label="Conversation">
      {[original, ...messages].map((message) => (
        <li
          key={message.id}
          className={cn(
            'rounded-lg border p-3 text-sm',
            message.internal
              ? 'border-dashed border-warning/50 bg-warning-subtle'
              : message.authorType === 'STAFF'
                ? 'border-primary/20 bg-primary/5'
                : 'bg-card',
          )}
        >
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{message.authorName}</span>
            <time dateTime={message.createdAt}>{when.format(new Date(message.createdAt))}</time>
            {message.internal ? (
              <span className="inline-flex items-center gap-1 font-medium text-warning">
                <Lock className="size-3" aria-hidden="true" /> Internal note
              </span>
            ) : null}
          </p>
          <p className="mt-1.5 whitespace-pre-wrap break-words">{message.body}</p>
        </li>
      ))}
    </ol>
  );
}
