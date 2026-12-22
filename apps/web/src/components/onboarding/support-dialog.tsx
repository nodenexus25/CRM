'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  SUPPORT_TICKET_CATEGORY_LABELS,
  type CreateSupportTicketInput,
  type SupportTicketCategory,
  type SupportTicketItem,
} from '@talentflow/types';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

type Category = Exclude<SupportTicketCategory, 'MIGRATION'>;
const CATEGORIES: Category[] = ['QUESTION', 'PROBLEM', 'BILLING', 'FEATURE_REQUEST'];

/**
 * "Contact support" / "Report a problem". The page address, browser and app
 * version are attached automatically so nobody has to describe their setup.
 */
export function SupportDialog({
  open,
  onOpenChange,
  defaultCategory = 'QUESTION',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultCategory?: Category;
}) {
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<Category>(defaultCategory);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = useMutation({
    mutationFn: () => {
      const payload: CreateSupportTicketInput = {
        category,
        subject,
        body,
        details: {
          pageUrl: window.location.href.slice(0, 500),
          userAgent: navigator.userAgent.slice(0, 400),
          appVersion: process.env.NEXT_PUBLIC_APP_VERSION || undefined,
        },
      };
      return api.post<SupportTicketItem>('/support/tickets', payload);
    },
    onSuccess: (ticket) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.support.all });
      toast.success(`Request ${ticket.reference} sent — we reply by email`);
      setSubject('');
      setBody('');
      setErrors({});
      onOpenChange(false);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.issues.length) {
        setErrors(Object.fromEntries(error.issues.map((issue) => [issue.path ?? '', issue.message])));
        return;
      }
      toast.error(error instanceof ApiError ? error.message : 'Could not send your request');
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Contact support</DialogTitle>
          <DialogDescription>We usually reply within one business day, by email.</DialogDescription>
        </DialogHeader>
        <form
          id="support-request"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit.mutate();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="support-category">What is it about?</Label>
            <Select value={category} onValueChange={(value) => setCategory(value as Category)}>
              <SelectTrigger id="support-category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CATEGORIES.map((item) => (
                  <SelectItem key={item} value={item}>
                    {SUPPORT_TICKET_CATEGORY_LABELS[item]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="support-subject">Summary</Label>
            <Input
              id="support-subject"
              value={subject}
              aria-invalid={Boolean(errors.subject)}
              onChange={(event) => setSubject(event.target.value)}
            />
            {errors.subject ? <p className="text-xs text-destructive">{errors.subject}</p> : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="support-body">Details</Label>
            <Textarea
              id="support-body"
              rows={5}
              value={body}
              aria-invalid={Boolean(errors.body)}
              placeholder={category === 'PROBLEM' ? 'What did you do, what did you expect, what happened instead?' : ''}
              onChange={(event) => setBody(event.target.value)}
            />
            {errors.body ? <p className="text-xs text-destructive">{errors.body}</p> : null}
            <p className="text-xs text-muted-foreground">The page address and browser are attached for us.</p>
          </div>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="support-request" disabled={submit.isPending}>
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
