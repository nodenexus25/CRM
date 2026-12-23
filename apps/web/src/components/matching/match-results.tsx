'use client';

import { AlertTriangle, Check, Minus } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { MATCH_FACTOR_LABELS, type MatchResultItem } from '@talentflow/types';

import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@talentflow/ui';

export function scoreTone(score: number): string {
  if (score >= 75) return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200';
  if (score >= 50) return 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200';
  return 'bg-muted text-muted-foreground';
}

export function ScorePill({ score }: { score: number }) {
  return (
    <span
      className={cn('inline-flex h-10 w-12 shrink-0 items-center justify-center rounded-md text-base font-semibold tabular-nums', scoreTone(score))}
      aria-label={`Match score ${score} out of 100`}
    >
      {score}
    </span>
  );
}

interface MatchResultsProps {
  items: MatchResultItem[];
  /** `job`: the items are candidates for a job. `candidate`: the items are jobs for a candidate. */
  mode: 'job' | 'candidate';
  selected?: Set<string>;
  onToggle?: (id: string) => void;
  /** Extra controls per row (e.g. "Add to job"). */
  action?: (item: MatchResultItem) => ReactNode;
}

/** A ranked list with each score's reasons. */
export function MatchResults({ items, mode, selected, onToggle, action }: MatchResultsProps) {
  return (
    <ol className="divide-y rounded-md border" aria-label={mode === 'job' ? 'Matching candidates' : 'Matching jobs'}>
      {items.map((item) => {
        const id = (mode === 'job' ? item.candidate?.id : item.job?.id) ?? '';
        const title = mode === 'job' ? item.candidate?.name : item.job?.title;
        const href = mode === 'job' ? `/candidates/${id}` : `/jobs/${id}`;
        const subtitle =
          mode === 'job'
            ? [item.candidate?.currentTitle, item.candidate?.currentCompany, item.candidate?.location].filter(Boolean).join(' · ')
            : [item.job?.referenceCode, item.job?.clientName, item.job?.location].filter(Boolean).join(' · ');
        return (
          <li key={id} className="flex gap-3 p-3" data-testid="match-row">
            {onToggle && !item.applicationId ? (
              <Checkbox
                className="mt-3"
                checked={selected?.has(id) ?? false}
                onCheckedChange={() => onToggle(id)}
                aria-label={`Select ${title}`}
              />
            ) : onToggle ? (
              <span className="w-4" />
            ) : null}
            <ScorePill score={item.score} />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Link href={href} className="font-medium hover:underline">
                  {title}
                </Link>
                {item.applicationId ? <Badge variant="secondary">In pipeline</Badge> : null}
                {item.flags.map((flag) => (
                  <Badge key={flag} variant="destructive" className="gap-1">
                    <AlertTriangle className="h-3 w-3" aria-hidden />
                    {flag}
                  </Badge>
                ))}
              </div>
              {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Why this score">
                {item.factors.map((factor) => (
                  <li key={factor.key} title={`${MATCH_FACTOR_LABELS[factor.key]}: ${Math.round(factor.score * 100)}% (weight ${Math.round(factor.weight * 100)}%)`}>
                    <span className="font-medium text-foreground">{MATCH_FACTOR_LABELS[factor.key]}</span> · {factor.detail}
                  </li>
                ))}
              </ul>
              {item.matchedSkills.length || item.missingSkills.length ? (
                <div className="flex flex-wrap gap-1">
                  {item.matchedSkills.map((skill) => (
                    <Badge key={`m-${skill}`} variant="outline" className="gap-1 border-emerald-300 text-emerald-800 dark:text-emerald-300">
                      <Check className="h-3 w-3" aria-hidden />
                      {skill}
                    </Badge>
                  ))}
                  {item.missingSkills.map((skill) => (
                    <Badge key={`x-${skill}`} variant="outline" className="gap-1 text-muted-foreground">
                      <Minus className="h-3 w-3" aria-hidden />
                      {skill}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </div>
            {action ? <div className="shrink-0 self-center">{action(item)}</div> : null}
          </li>
        );
      })}
    </ol>
  );
}
