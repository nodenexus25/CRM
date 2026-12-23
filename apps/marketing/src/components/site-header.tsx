'use client';

import { Menu, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

import { cn } from '@/lib/cn';
import { NAV, site } from '@/lib/site';

import { LinkButton } from './button';
import { Logo } from './logo';

export function SiteHeader() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  useEffect(() => setOpen(false), [pathname]);

  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:rounded focus:bg-background focus:px-3 focus:py-2">
        Skip to content
      </a>
      <div className="container flex h-16 items-center justify-between gap-4">
        <Link href="/" className="rounded-md text-primary">
          <Logo />
          <span className="sr-only">{site.name} home</span>
        </Link>

        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={pathname.startsWith(item.href) ? 'page' : undefined}
              className={cn(
                'rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
                pathname.startsWith(item.href) && 'text-foreground',
              )}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <LinkButton href={`${site.appUrl}/login`} variant="ghost" size="sm" className="hidden sm:inline-flex">
            Sign in
          </LinkButton>
          <LinkButton href="/demo/" variant="outline" size="sm" className="hidden sm:inline-flex">
            Book a demo
          </LinkButton>
          <LinkButton href={`${site.appUrl}/signup`} size="sm">
            Start free trial
          </LinkButton>
          <button
            type="button"
            className="inline-flex size-9 items-center justify-center rounded-md hover:bg-accent md:hidden"
            aria-expanded={open}
            aria-controls="mobile-nav"
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? <X className="size-5" aria-hidden="true" /> : <Menu className="size-5" aria-hidden="true" />}
          </button>
        </div>
      </div>

      {open ? (
        <nav id="mobile-nav" aria-label="Main" className="border-t border-border bg-background md:hidden">
          <ul className="container space-y-1 py-3">
            {[...NAV, { href: '/demo/', label: 'Book a demo' }].map((item) => (
              <li key={item.href}>
                <Link href={item.href} className="block rounded-md px-3 py-2 text-sm hover:bg-accent">
                  {item.label}
                </Link>
              </li>
            ))}
            <li>
              <a href={`${site.appUrl}/login`} className="block rounded-md px-3 py-2 text-sm hover:bg-accent">
                Sign in
              </a>
            </li>
          </ul>
        </nav>
      ) : null}
    </header>
  );
}
