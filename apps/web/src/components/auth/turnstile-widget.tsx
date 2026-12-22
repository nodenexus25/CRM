'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** Public site key; when unset (local development, tests) the check is off and no script loads. */
export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '';
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render(element: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<void> | null = null;
function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  scriptPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Turnstile failed to load'));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/**
 * The bot check for signup, password reset and the demo form (Phase 5 /
 * Module 6). Holds the current token; `headers()` is what the request sends
 * (`X-Turnstile-Token`), and `reset()` asks for a fresh token after a failed
 * submit, since each token is single use.
 */
export function useTurnstile() {
  const [token, setToken] = useState<string | null>(null);
  const widgetId = useRef<string | null>(null);
  const reset = useCallback(() => {
    setToken(null);
    if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
  }, []);
  return {
    enabled: Boolean(TURNSTILE_SITE_KEY),
    token,
    ready: !TURNSTILE_SITE_KEY || Boolean(token),
    headers: (): Record<string, string> => (token ? { 'X-Turnstile-Token': token } : {}),
    reset,
    widget: <TurnstileWidget onToken={setToken} widgetIdRef={widgetId} />,
  };
}

function TurnstileWidget({ onToken, widgetIdRef }: { onToken: (token: string | null) => void; widgetIdRef: React.MutableRefObject<string | null> }) {
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !container.current) return;
    let cancelled = false;
    loadScript()
      .then(() => {
        if (cancelled || !container.current || !window.turnstile) return;
        widgetIdRef.current = window.turnstile.render(container.current, {
          sitekey: TURNSTILE_SITE_KEY,
          action: 'form',
          appearance: 'interaction-only',
          callback: (value: string) => onToken(value),
          'expired-callback': () => onToken(null),
          'error-callback': () => onToken(null),
        });
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) window.turnstile.remove(widgetIdRef.current);
      widgetIdRef.current = null;
    };
  }, [onToken, widgetIdRef]);

  if (!TURNSTILE_SITE_KEY) return null;
  return (
    <div>
      <div ref={container} data-testid="turnstile" />
      {failed ? <p className="text-xs text-destructive">The security check could not load. Disable blockers for this page and reload.</p> : null}
    </div>
  );
}
