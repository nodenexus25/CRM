'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';

import type { TourKey, UiState } from '@talentflow/types';

import { Button } from '@/components/ui/button';
import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

interface TourStep {
  /** `[data-tour="…"]` anchor; a missing anchor skips the step. */
  target: string;
  title: string;
  body: string;
}

const TOURS: Record<TourKey, { path: string; steps: TourStep[] }> = {
  dashboard: {
    path: '/dashboard',
    steps: [
      { target: 'nav', title: 'Everything in one place', body: 'Jobs, candidates, clients, submissions and reports live here. Your role decides what you see.' },
      { target: 'search', title: 'Search anything', body: 'Press Ctrl/⌘ K to jump to any job, candidate or client, or to run a command.' },
      { target: 'help', title: 'Help is one click away', body: 'Restart this tour, read the guides or message our team — including a free assisted migration.' },
    ],
  },
  candidates: {
    path: '/candidates',
    steps: [
      { target: 'nav', title: 'Your talent database', body: 'Upload resumes to parse them, or import a spreadsheet from your old system.' },
    ],
  },
  jobs: {
    path: '/jobs',
    steps: [{ target: 'nav', title: 'Requisitions', body: 'Open a job, then add candidates to its pipeline and submit them to the client.' }],
  },
  pipeline: {
    path: '/jobs',
    steps: [{ target: 'nav', title: 'Pipeline', body: 'Drag cards between stages; stale cards are flagged after each stage’s SLA.' }],
  },
};

const START_EVENT = 'tf:start-tour';

/** Opens a tour now, whether or not it was seen (Help → Take the product tour). */
export function startProductTour(tour: TourKey): void {
  window.dispatchEvent(new CustomEvent<TourKey>(START_EVENT, { detail: tour }));
}

/**
 * A light product tour: a highlighted anchor and a card next to it, one step
 * at a time. It starts by itself the first time a user lands on a toured page
 * (seen tours are stored per user on the API, so a second device does not
 * replay them) and never blocks the page: Escape or "Skip" closes it.
 */
export function ProductTour() {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const [active, setActive] = useState<TourKey | null>(null);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);

  const uiState = useQuery({
    queryKey: queryKeys.onboarding.uiState,
    queryFn: () => api.get<UiState>('/onboarding/ui-state'),
    staleTime: Infinity,
  });

  const markSeen = useMutation({
    mutationFn: (tour: TourKey) => api.post<UiState>(`/onboarding/tours/${tour}/seen`),
    onSuccess: (next) => queryClient.setQueryData(queryKeys.onboarding.uiState, next),
  });

  const steps = active ? TOURS[active].steps.filter((step) => anchor(step.target)) : [];
  const step = steps[index] ?? null;

  const close = useCallback(() => {
    if (active) markSeen.mutate(active);
    setActive(null);
    setIndex(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `markSeen` identity is stable enough
  }, [active]);

  // Auto-start the dashboard tour once, after the onboarding wizard.
  useEffect(() => {
    if (!uiState.data || active) return;
    if (pathname !== TOURS.dashboard.path || uiState.data.tours.dashboard) return;
    if (navigator.webdriver) return; // automated browsers (Playwright) start tours explicitly
    const timer = window.setTimeout(() => setActive('dashboard'), 800);
    return () => window.clearTimeout(timer);
  }, [uiState.data, pathname, active]);

  useEffect(() => {
    const onStart = (event: Event) => {
      setIndex(0);
      setActive((event as CustomEvent<TourKey>).detail);
    };
    window.addEventListener(START_EVENT, onStart);
    return () => window.removeEventListener(START_EVENT, onStart);
  }, []);

  useLayoutEffect(() => {
    if (!step) {
      setRect(null);
      return;
    }
    const element = anchor(step.target);
    const update = () => setRect(element?.getBoundingClientRect() ?? null);
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [step]);

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, close]);

  if (!active || !step || !rect) return null;

  const last = index === steps.length - 1;
  const cardTop = Math.min(rect.bottom + 12, window.innerHeight - 200);
  const cardLeft = Math.max(12, Math.min(rect.left, window.innerWidth - 332));

  return (
    <div className="pointer-events-none fixed inset-0 z-[60]" data-testid="product-tour">
      <div
        aria-hidden="true"
        className="absolute rounded-lg ring-2 ring-primary ring-offset-2 ring-offset-background transition-all"
        style={{ top: rect.top - 4, left: rect.left - 4, width: rect.width + 8, height: Math.min(rect.height + 8, window.innerHeight - rect.top) }}
      />
      <div
        role="dialog"
        aria-modal="false"
        aria-labelledby="product-tour-title"
        className="pointer-events-auto absolute w-80 rounded-lg border bg-popover p-4 text-popover-foreground shadow-popover"
        style={{ top: cardTop, left: cardLeft }}
      >
        <div className="flex items-start justify-between gap-2">
          <p id="product-tour-title" className="font-medium">
            {step.title}
          </p>
          <Button size="icon" variant="ghost" className="-mr-2 -mt-2 size-7" aria-label="Close tour" onClick={close}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{step.body}</p>
        <div className="mt-4 flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            {index + 1} / {steps.length}
          </span>
          <div className="flex gap-2">
            {last ? null : (
              <Button size="sm" variant="ghost" onClick={close}>
                Skip
              </Button>
            )}
            <Button size="sm" onClick={() => (last ? close() : setIndex((value) => value + 1))}>
              {last ? 'Done' : 'Next'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function anchor(target: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const elements = Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${target}"]`));
  // The sidebar exists twice (desktop + mobile drawer); take the visible one.
  return elements.find((element) => element.offsetParent !== null) ?? null;
}
