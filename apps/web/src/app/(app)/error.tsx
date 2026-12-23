'use client';

import { AlertTriangle, Bug, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';

import { SupportDialog } from '@/components/onboarding/support-dialog';
import { Button } from '@/components/ui/button';

/**
 * A screen inside the workspace crashed while rendering. The shell (sidebar,
 * top bar) stays; this replaces only the page, offers a retry, and turns the
 * crash into a support request with its digest attached (Phase 5 / Module 8).
 */
export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [reportOpen, setReportOpen] = useState(false);

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div role="alert" className="mx-auto flex max-w-lg flex-col items-center gap-4 py-24 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        <AlertTriangle className="size-6" aria-hidden="true" />
      </span>
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">This page ran into a problem</h1>
        <p className="text-sm text-muted-foreground">
          Your data is safe. Try again; if it keeps happening, tell us and we will look into it.
        </p>
        {error.digest ? <p className="text-xs text-muted-foreground">Reference: {error.digest}</p> : null}
      </div>
      <div className="flex gap-2">
        <Button onClick={reset}>
          <RotateCcw className="size-4" aria-hidden="true" /> Try again
        </Button>
        <Button variant="outline" onClick={() => setReportOpen(true)}>
          <Bug className="size-4" aria-hidden="true" /> Report a problem
        </Button>
      </div>
      <SupportDialog
        open={reportOpen}
        onOpenChange={setReportOpen}
        defaultCategory="PROBLEM"
        defaultSubject="A page showed an error"
        errorDigest={error.digest}
      />
    </div>
  );
}
