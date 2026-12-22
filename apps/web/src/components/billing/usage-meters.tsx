'use client';

import { LIMIT_KEYS, LIMITS, type EntitlementsView } from '@talentflow/types';

import { cn } from '@talentflow/ui';

import { formatLimit } from './format';

/** One bar per limit: usage against the plan, amber from 80 %, red at 100 %. */
export function UsageMeters({ view }: { view: EntitlementsView }) {
  const keys = LIMIT_KEYS.filter((key) => !LIMITS[key].phase);
  return (
    <ul className="grid gap-4 sm:grid-cols-2" data-testid="usage-meters">
      {keys.map((key) => {
        const status = view.limits[key];
        const definition = LIMITS[key];
        const percent = status.percent === null ? 0 : Math.min(100, status.percent);
        const tone = status.percent === null ? 'bg-primary/40' : status.percent >= 100 ? 'bg-destructive' : status.percent >= 80 ? 'bg-warning' : 'bg-primary';
        return (
          <li key={key} className="space-y-1.5" data-testid={`meter-${key}`}>
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="font-medium">{definition.label}</span>
              <span className="tabular-nums text-muted-foreground">
                {status.usage.toLocaleString('en-US')} / {formatLimit(status.limit)}
                {definition.window === 'month' ? ' this month' : definition.window === 'day' ? ' today' : ''}
              </span>
            </div>
            <div
              className="h-2 overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-label={definition.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={status.percent ?? undefined}
            >
              <div className={cn('h-full rounded-full transition-all', tone)} style={{ width: `${status.limit === null ? 4 : percent}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
