'use client';

import { articlesForPath } from '@talentflow/help';
import { Bug, BookOpen, Compass, FileText, Inbox, Keyboard, LifeBuoy, MessageSquare, Truck } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useMemo, useState } from 'react';

import { MigrationRequestDialog } from '@/components/onboarding/migration-request-dialog';
import { startProductTour } from '@/components/onboarding/product-tour';
import { SupportDialog } from '@/components/onboarding/support-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/**
 * Top-bar help & support widget (Phase 5 / Modules 3 and 8): articles about
 * the current screen, the help centre, the tour, and the ways to reach us.
 */
export function HelpMenu() {
  const pathname = usePathname();
  const [support, setSupport] = useState<null | 'QUESTION' | 'PROBLEM'>(null);
  const [migrationOpen, setMigrationOpen] = useState(false);
  const forThisPage = useMemo(() => (pathname.startsWith('/help') ? [] : articlesForPath(pathname).slice(0, 3)), [pathname]);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Help and support" data-tour="help">
            <LifeBuoy className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {forThisPage.length ? (
            <>
              <DropdownMenuLabel>Help for this page</DropdownMenuLabel>
              {forThisPage.map((article) => (
                <DropdownMenuItem key={article.slug} asChild>
                  <Link href={`/help/${article.slug}`}>
                    <FileText className="size-4" aria-hidden="true" /> {article.title}
                  </Link>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
            </>
          ) : null}
          <DropdownMenuLabel>Help</DropdownMenuLabel>
          <DropdownMenuItem asChild>
            <Link href="/help">
              <BookOpen className="size-4" aria-hidden="true" /> Help centre
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => startProductTour('dashboard')}>
            <Compass className="size-4" aria-hidden="true" /> Take the product tour
          </DropdownMenuItem>
          <DropdownMenuItem disabled>
            <Keyboard className="size-4" aria-hidden="true" /> Search anywhere: Ctrl/⌘ K
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Talk to us</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => setSupport('QUESTION')}>
            <MessageSquare className="size-4" aria-hidden="true" /> Contact support
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setSupport('PROBLEM')}>
            <Bug className="size-4" aria-hidden="true" /> Report a problem
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setMigrationOpen(true)}>
            <Truck className="size-4" aria-hidden="true" /> Request assisted migration
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href="/support">
              <Inbox className="size-4" aria-hidden="true" /> Your requests
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <SupportDialog
        open={support !== null}
        onOpenChange={(open) => {
          if (!open) setSupport(null);
        }}
        defaultCategory={support ?? 'QUESTION'}
      />
      <MigrationRequestDialog open={migrationOpen} onOpenChange={setMigrationOpen} />
    </>
  );
}
