'use client';

import { ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';

import { cn } from '@talentflow/ui';

import { EmptyState } from '@/components/ui/empty-state';
import { PLATFORM_SESSION_EVENT } from '@/lib/api-client';
import { useSession } from '@/providers/session-provider';

export const CONSOLE_SECTIONS = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/tenants', label: 'Workspaces' },
  { href: '/admin/leads', label: 'Leads' },
  { href: '/admin/support', label: 'Support' },
  { href: '/admin/flags', label: 'Feature flags' },
  { href: '/admin/queues', label: 'Queues' },
  { href: '/admin/failed-jobs', label: 'Failed jobs' },
  { href: '/admin/billing', label: 'Webhooks & drift' },
  { href: '/admin/deliverability', label: 'Deliverability' },
  { href: '/admin/emails', label: 'Emails' },
  { href: '/admin/announcements', label: 'Announcements' },
  { href: '/admin/maintenance', label: 'Maintenance' },
  { href: '/admin/audit', label: 'Audit log' },
] as const;

/**
 * Frame of the platform console. Super admins only; a console call answered
 * 403 `PLATFORM_SESSION_REQUIRED` (a normal session, or one that expired)
 * sends them to the platform sign-in and back here afterwards.
 */
export function ConsoleShell({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    const onRequired = () => router.replace(`/admin/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    window.addEventListener(PLATFORM_SESSION_EVENT, onRequired);
    return () => window.removeEventListener(PLATFORM_SESSION_EVENT, onRequired);
  }, [router]);

  if (!user?.isSuperAdmin) {
    return (
      <EmptyState
        icon={ShieldAlert}
        title="Platform administrators only"
        description="The platform console is not part of any workspace role."
      />
    );
  }

  return (
    <div className="space-y-5">
      <nav aria-label="Platform console" className="-mx-1 flex gap-1 overflow-x-auto border-b pb-px">
        {CONSOLE_SECTIONS.map((section) => {
          const active = section.href === '/admin' ? pathname === '/admin' : pathname === section.href || pathname.startsWith(`${section.href}/`);
          return (
            <Link
              key={section.href}
              href={section.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'whitespace-nowrap rounded-t-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground',
                active && 'border-b-2 border-primary text-foreground',
              )}
            >
              {section.label}
            </Link>
          );
        })}
      </nav>
      {children}
    </div>
  );
}
