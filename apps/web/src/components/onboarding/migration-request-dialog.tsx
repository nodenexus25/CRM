'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import {
  MIGRATION_SOURCE_LABELS,
  MIGRATION_SOURCES,
  type CreateSupportTicketInput,
  type MigrationSource,
  type SupportTicketItem,
} from '@talentflow/types';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

type Source = MigrationSource | 'OTHER';

/** "Have us move it for you" — opens a MIGRATION support ticket. */
export function MigrationRequestDialog({
  trigger,
  open: controlledOpen,
  onOpenChange,
}: {
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const [source, setSource] = useState<Source>('ZOHO_RECRUIT');
  const [otherSource, setOtherSource] = useState('');
  const [candidates, setCandidates] = useState('');
  const [clients, setClients] = useState('');
  const [jobs, setJobs] = useState('');
  const [includesResumes, setIncludesResumes] = useState(true);
  const [preferredStart, setPreferredStart] = useState('');
  const [notes, setNotes] = useState('');

  const submit = useMutation({
    mutationFn: () => {
      const body: CreateSupportTicketInput = {
        category: 'MIGRATION',
        subject: `Assisted migration from ${source === 'OTHER' ? otherSource || 'another system' : MIGRATION_SOURCE_LABELS[source]}`,
        body: notes,
        details: {
          source,
          ...(source === 'OTHER' && otherSource ? { otherSource } : {}),
          approxCandidates: Number(candidates || 0),
          approxClients: Number(clients || 0),
          approxJobs: Number(jobs || 0),
          includesResumes,
          ...(preferredStart ? { preferredStart } : {}),
        },
      };
      return api.post<SupportTicketItem>('/support/tickets', body);
    },
    onSuccess: (ticket) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.support.all });
      toast.success(`Request ${ticket.reference} sent — we will email you within one business day`);
      setOpen(false);
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Could not send the request'),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Request an assisted migration</DialogTitle>
          <DialogDescription>
            Tell us roughly what you have. A specialist replies with an export checklist, runs a test import and then
            the cut-over.
          </DialogDescription>
        </DialogHeader>

        <form
          id="migration-request"
          className="grid gap-4 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            submit.mutate();
          }}
        >
          <div className="space-y-2 sm:col-span-3">
            <Label htmlFor="migration-source">Moving from</Label>
            <Select value={source} onValueChange={(value) => setSource(value as Source)}>
              <SelectTrigger id="migration-source">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MIGRATION_SOURCES.map((item) => (
                  <SelectItem key={item} value={item}>
                    {MIGRATION_SOURCE_LABELS[item]}
                  </SelectItem>
                ))}
                <SelectItem value="OTHER">Something else</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {source === 'OTHER' ? (
            <div className="space-y-2 sm:col-span-3">
              <Label htmlFor="migration-other">Which system?</Label>
              <Input id="migration-other" value={otherSource} onChange={(event) => setOtherSource(event.target.value)} />
            </div>
          ) : null}
          <NumberField id="migration-candidates" label="Candidates" value={candidates} onChange={setCandidates} />
          <NumberField id="migration-clients" label="Clients" value={clients} onChange={setClients} />
          <NumberField id="migration-jobs" label="Jobs" value={jobs} onChange={setJobs} />
          <div className="flex items-center gap-2 sm:col-span-3">
            <Checkbox
              id="migration-resumes"
              checked={includesResumes}
              onCheckedChange={(value) => setIncludesResumes(value === true)}
            />
            <Label htmlFor="migration-resumes" className="font-normal">
              Include resumes and attachments
            </Label>
          </div>
          <div className="space-y-2 sm:col-span-3">
            <Label htmlFor="migration-start">When would you like to switch? (optional)</Label>
            <Input
              id="migration-start"
              placeholder="e.g. first week of next month"
              value={preferredStart}
              onChange={(event) => setPreferredStart(event.target.value)}
            />
          </div>
          <div className="space-y-2 sm:col-span-3">
            <Label htmlFor="migration-notes">Anything we should know? (optional)</Label>
            <Textarea id="migration-notes" rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
          </div>
        </form>

        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form="migration-request" disabled={submit.isPending}>
            Send request
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NumberField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label} (approx.)</Label>
      <Input
        id={id}
        inputMode="numeric"
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/[^0-9]/g, ''))}
      />
    </div>
  );
}
