'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { site } from '@/lib/site';
import { captureUtm } from '@/lib/utm';

import { Button } from './button';

/**
 * Cookie / analytics consent.
 *
 * The site sets no cookies of its own. The only optional thing is analytics
 * (Plausible: cookieless, no personal data), and it is still loaded only after
 * a visitor says yes, so the default is nothing third-party at all. The choice
 * lives in localStorage (`tf_consent`), versioned so a change of what we ask
 * for asks again.
 */
const KEY = 'tf_consent';
const VERSION = 1;
const EVENT = 'tf-consent-change';

type Choice = 'granted' | 'denied';

function readChoice(): Choice | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { v?: number; analytics?: Choice };
    return parsed.v === VERSION && (parsed.analytics === 'granted' || parsed.analytics === 'denied') ? parsed.analytics : null;
  } catch {
    return null;
  }
}

function writeChoice(choice: Choice): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ v: VERSION, analytics: choice, at: new Date().toISOString() }));
  } catch {
    // Private mode: the choice lasts for this page view only.
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: choice }));
}

function useConsent(): [Choice | null | undefined, (choice: Choice) => void] {
  // undefined = not read yet (server render / first paint): render nothing.
  const [choice, setChoice] = useState<Choice | null | undefined>(undefined);
  useEffect(() => {
    setChoice(readChoice());
    const onChange = (event: Event) => setChoice((event as CustomEvent<Choice | null>).detail);
    window.addEventListener(EVENT, onChange);
    return () => window.removeEventListener(EVENT, onChange);
  }, []);
  return [choice, useCallback((next: Choice) => writeChoice(next), [])];
}

export function ConsentBanner() {
  const [choice, choose] = useConsent();
  // Without an analytics host configured there is nothing to consent to.
  if (!site.analyticsDomain || choice !== null) return null;
  return (
    <div
      role="dialog"
      aria-live="polite"
      aria-label="Analytics consent"
      data-testid="consent-banner"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto max-w-2xl rounded-xl border border-border bg-card p-4 shadow-lg sm:inset-x-6 sm:p-5"
    >
      <p className="text-sm text-foreground">
        We would like to count visits with privacy-friendly analytics: no cookies, no tracking across sites, nothing that identifies you. Is
        that OK?{' '}
        <Link href="/legal/cookies/" className="font-medium text-primary underline underline-offset-4">
          Cookie policy
        </Link>
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => choose('granted')}>
          Allow analytics
        </Button>
        <Button size="sm" variant="outline" onClick={() => choose('denied')}>
          No thanks
        </Button>
      </div>
    </div>
  );
}

/** Footer link that clears the choice so the banner asks again. */
export function ConsentSettingsLink() {
  if (!site.analyticsDomain) return null;
  return (
    <button
      type="button"
      className="hover:text-foreground"
      onClick={() => {
        try {
          window.localStorage.removeItem(KEY);
        } catch {
          // ignore
        }
        window.dispatchEvent(new CustomEvent(EVENT, { detail: null }));
      }}
    >
      Analytics settings
    </button>
  );
}

declare global {
  interface Window {
    plausible?: ((event: string, options?: { props?: Record<string, string> }) => void) & { q?: unknown[] };
  }
}

/** Loads the analytics script once consent is granted; removes it on withdrawal. */
export function Analytics() {
  const [choice] = useConsent();
  // First-touch campaign parameters, kept for the visit (no cookie).
  useEffect(() => captureUtm(), []);
  useEffect(() => {
    if (!site.analyticsDomain) return;
    const existing = document.getElementById('tf-analytics');
    if (choice === 'granted' && !existing) {
      window.plausible =
        window.plausible ??
        Object.assign((...args: unknown[]) => (window.plausible!.q = [...(window.plausible!.q ?? []), args]), { q: [] as unknown[] });
      const script = document.createElement('script');
      script.id = 'tf-analytics';
      script.defer = true;
      script.dataset.domain = site.analyticsDomain;
      script.src = site.analyticsScript;
      document.head.appendChild(script);
    } else if (choice !== 'granted' && existing) {
      existing.remove();
      delete window.plausible;
    }
  }, [choice]);
  return null;
}

/** Records a goal when analytics is on; a no-op otherwise. */
export function track(event: string, props?: Record<string, string>): void {
  if (typeof window !== 'undefined' && window.plausible) window.plausible(event, props ? { props } : undefined);
}
