'use client';

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

import { site } from '@/lib/site';

/**
 * Cloudflare Turnstile, rendered only when NEXT_PUBLIC_TURNSTILE_SITE_KEY is
 * set (the API's HumanCheckGuard enforces it only when TURNSTILE_SECRET_KEY
 * is). The token goes in the `X-Turnstile-Token` header, never the body.
 */
export interface TurnstileHandle {
  token(): string | undefined;
  reset(): void;
}

interface TurnstileApi {
  render(element: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId: string): void;
  getResponse(widgetId: string): string | undefined;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

function loadScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  return new Promise((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_SRC}"]`);
    if (!script) {
      script = document.createElement('script');
      script.src = SCRIPT_SRC;
      script.async = true;
      document.head.appendChild(script);
    }
    script.addEventListener('load', () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile missing'))));
    script.addEventListener('error', () => reject(new Error('turnstile failed to load')));
  });
}

export const Turnstile = forwardRef<TurnstileHandle>(function Turnstile(_props, ref) {
  const container = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);

  useImperativeHandle(ref, () => ({
    token: () => (widget.current && window.turnstile ? window.turnstile.getResponse(widget.current) : undefined),
    reset: () => {
      if (widget.current && window.turnstile) window.turnstile.reset(widget.current);
    },
  }));

  useEffect(() => {
    if (!site.turnstileSiteKey || !container.current) return;
    let cancelled = false;
    loadScript()
      .then((api) => {
        if (cancelled || !container.current || widget.current) return;
        widget.current = api.render(container.current, { sitekey: site.turnstileSiteKey, action: 'demo-request' });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!site.turnstileSiteKey) return null;
  return <div ref={container} className="min-h-[65px]" />;
});
