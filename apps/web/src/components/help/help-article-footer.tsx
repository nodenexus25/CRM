'use client';

import { useState } from 'react';

import { SupportDialog } from '@/components/onboarding/support-dialog';
import { Button } from '@/components/ui/button';

/** "Still stuck?" under every in-app article: one click to a support request. */
export function HelpArticleFooter({ slug }: { slug: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-5 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="font-medium">Still stuck?</p>
        <p className="text-sm text-muted-foreground">Ask the team. We usually reply within one business day.</p>
      </div>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Contact support
      </Button>
      <SupportDialog open={open} onOpenChange={setOpen} defaultSubject={`Question about “${slug.replace(/-/g, ' ')}”`} />
    </div>
  );
}
