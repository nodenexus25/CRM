'use client';

import { BookOpen, Compass, Inbox, Keyboard, LifeBuoy, MessageSquare, Truck } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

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

/** Top-bar help & support widget (Phase 5 / Module 3). */
export function HelpMenu() {
  const [supportOpen, setSupportOpen] = useState(false);
  const [migrationOpen, setMigrationOpen] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Help and support" data-tour="help">
            <LifeBuoy className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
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
          <DropdownMenuItem onSelect={() => setSupportOpen(true)}>
            <MessageSquare className="size-4" aria-hidden="true" /> Contact support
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

      <SupportDialog open={supportOpen} onOpenChange={setSupportOpen} />
      <MigrationRequestDialog open={migrationOpen} onOpenChange={setMigrationOpen} />
    </>
  );
}
