'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { toast } from 'sonner';

import { SECURITY_ACTION_EVENT } from '@/lib/api-client';
import type { ApiError } from '@/lib/api-error';

const TARGET = {
  TWO_FACTOR_SETUP_REQUIRED: { path: '/settings/security', query: 'required=2fa', message: 'Your workspace requires two-factor authentication. Set it up to continue.' },
  PASSWORD_EXPIRED: { path: '/settings/profile', query: 'required=password', message: 'Your password has expired. Choose a new one to continue.' },
} as const;

/**
 * Listens for the 403s the workspace security policy raises and sends the
 * member to the one screen that resolves it, once — wherever the request came from.
 */
export function SecurityGate() {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    const onAction = (event: Event) => {
      const error = (event as CustomEvent<ApiError>).detail;
      const target = TARGET[error.code as keyof typeof TARGET];
      if (!target || pathname === target.path) return;
      toast.warning(target.message, { id: 'security-action' });
      router.replace(`${target.path}?${target.query}`);
    };
    window.addEventListener(SECURITY_ACTION_EVENT, onAction);
    return () => window.removeEventListener(SECURITY_ACTION_EVENT, onAction);
  }, [pathname, router]);

  return null;
}
