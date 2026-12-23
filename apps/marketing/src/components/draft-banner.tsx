import { AlertTriangle } from 'lucide-react';
import type { ReactNode } from 'react';

/** Shown on legal templates and unverified comparisons until someone signs them off. */
export function DraftBanner({ children }: { children: ReactNode }) {
  return (
    <div role="note" data-testid="draft-banner" className="flex items-start gap-3 rounded-lg border border-warning/30 bg-warning-subtle px-4 py-3 text-sm">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}
