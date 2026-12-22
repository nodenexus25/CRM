'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileDown, ShieldX } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

import type { CandidateDetail, DataExportItem, ErasureResult } from '@talentflow/types';

import { Alert, AlertDescription } from '@/components/ui/alert';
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
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

/** Data-subject rights on one candidate: export everything held (access request) and erase (right to erasure). */
export function CandidatePrivacyActions({ candidate }: { candidate: CandidateDetail }) {
  const { has } = useSession();
  const router = useRouter();
  const queryClient = useQueryClient();
  const canExport = has('candidate:export') && has('candidate:view_pii');
  const canErase = has('candidate:delete') && has('candidate:view_pii');
  const [open, setOpen] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const exportData = useMutation({
    mutationFn: () => api.post<DataExportItem & { url: string }>(`/compliance/candidates/${candidate.id}/export`),
    onSuccess: (result) => {
      toast.success('Candidate data exported');
      window.open(result.url, '_blank', 'noopener');
    },
    onError: (caught) => toast.error(describeApiError(caught)),
  });

  const erase = useMutation({
    mutationFn: () => api.post<ErasureResult>(`/compliance/candidates/${candidate.id}/erase`, { confirmName, reason }),
    onSuccess: () => {
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.candidates.all });
      toast.success('Personal data erased. The erasure is recorded under Data & privacy.');
      router.push('/candidates');
    },
    onError: (caught) => setError(describeApiError(caught)),
  });

  if (!canExport && !canErase) return null;

  return (
    <>
      {canExport ? (
        <Button variant="outline" size="sm" loading={exportData.isPending} onClick={() => exportData.mutate()}>
          <FileDown className="size-4" aria-hidden="true" />
          Export data
        </Button>
      ) : null}
      {canErase ? (
        <Button variant="outline" size="sm" className="text-destructive" onClick={() => setOpen(true)}>
          <ShieldX className="size-4" aria-hidden="true" />
          Erase
        </Button>
      ) : null}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Erase {candidate.fullName}’s personal data?</DialogTitle>
            <DialogDescription>
              Contact details, resumes, work history, notes, emails and files are permanently deleted. Placements and
              figures stay, as “Erased candidate”. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="erase-reason">Reason (kept in the erasure record)</Label>
              <Textarea id="erase-reason" rows={2} placeholder="Candidate asked by email on 3 March" value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="erase-name">
                Type <strong>{candidate.fullName}</strong> to confirm
              </Label>
              <Input id="erase-name" autoComplete="off" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              loading={erase.isPending}
              disabled={reason.trim().length < 3 || confirmName.trim().toLowerCase() !== candidate.fullName.trim().toLowerCase()}
              onClick={() => {
                setError(null);
                erase.mutate();
              }}
            >
              Erase permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
