'use client';

import { HELP_ARTICLES, helpCategory, searchHelp } from '@talentflow/help';
import { Search } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';

/**
 * Filters the help index as you type. Runs entirely in the browser over the
 * article index (titles, summaries, keywords); article text is not shipped.
 */
export function HelpSearch() {
  const [query, setQuery] = useState('');
  const results = useMemo(() => (query.trim() ? searchHelp(query) : []), [query]);

  return (
    <div className="mx-auto w-full max-w-xl text-left">
      <label htmlFor="help-search" className="sr-only">
        Search the help centre
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input
          id="help-search"
          type="search"
          value={query}
          autoComplete="off"
          placeholder={`Search ${HELP_ARTICLES.length} articles: “2FA”, “import”, “GST invoice”…`}
          onChange={(event) => setQuery(event.target.value)}
          className="h-12 w-full rounded-xl border border-input bg-background pl-10 pr-4 text-base shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      {query.trim() ? (
        <div className="mt-3 rounded-xl border border-border bg-card shadow-card" aria-live="polite">
          {results.length ? (
            <ul className="divide-y divide-border" data-testid="help-results">
              {results.slice(0, 8).map((article) => (
                <li key={article.slug}>
                  <Link href={`/help/${article.slug}/`} className="block px-4 py-3 hover:bg-accent">
                    <span className="font-medium">{article.title}</span>
                    <span className="ml-2 text-xs text-muted-foreground">{helpCategory(article.category).title}</span>
                    <span className="mt-0.5 block text-sm text-muted-foreground">{article.summary}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-3 text-sm text-muted-foreground">No article matches “{query.trim()}”. Try fewer words, or email us.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
