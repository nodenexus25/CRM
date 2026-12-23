'use client';

import { useQuery } from '@tanstack/react-query';
import { Search, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';

import type { SemanticSearchResponse } from '@talentflow/types';

import { AiProvenanceBadge } from '@/components/ai/ai-provenance';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

import { ScorePill } from './match-results';

/** "Describe who you need": semantic + full-text candidate search. */
export function SemanticSearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');

  const results = useQuery({
    queryKey: queryKeys.matching.search(query),
    queryFn: () => api.get<SemanticSearchResponse>('/matching/search', { query: { q: query, limit: 20 } }),
    enabled: query.length >= 2,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setQuery(draft.trim());
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" aria-hidden /> AI search
          </DialogTitle>
          <DialogDescription>Describe who you need in plain words, such as “React developer in Pune who has led a team”.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex gap-2">
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Who are you looking for?"
            aria-label="Describe the candidate"
            maxLength={300}
            autoFocus
          />
          <Button type="submit" disabled={draft.trim().length < 2}>
            <Search className="h-4 w-4" aria-hidden /> Search
          </Button>
        </form>

        <div className="max-h-[60vh] space-y-2 overflow-y-auto">
          {!query ? null : results.isLoading ? (
            [0, 1, 2].map((index) => <Skeleton key={index} className="h-14 w-full" />)
          ) : results.isError ? (
            <p className="text-sm text-destructive">{describeApiError(results.error)}</p>
          ) : !results.data?.items.length ? (
            <EmptyState icon={Search} title="No one matches that yet" description="Try other words, or fewer of them." />
          ) : (
            <>
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{results.data.items.length} best matches</span>
                <AiProvenanceBadge provenance={results.data.provenance} />
              </div>
              <ol className="divide-y rounded-md border" aria-label="Search results" data-testid="semantic-results">
                {results.data.items.map((hit) => (
                  <li key={hit.candidate.id} className="flex items-center gap-3 p-3">
                    <ScorePill score={hit.score} />
                    <div className="min-w-0 flex-1">
                      <Link href={`/candidates/${hit.candidate.id}`} className="font-medium hover:underline" onClick={() => onOpenChange(false)}>
                        {hit.candidate.name}
                      </Link>
                      <p className="truncate text-sm text-muted-foreground">
                        {[hit.candidate.currentTitle, hit.candidate.currentCompany, hit.candidate.location].filter(Boolean).join(' · ')}
                      </p>
                      {hit.matchedTerms.length ? (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {hit.matchedTerms.map((term) => (
                            <Badge key={term} variant="outline" className="text-xs">
                              {term}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
