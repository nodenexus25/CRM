'use client';

import { articlesInCategory, HELP_ARTICLES, HELP_CATEGORIES, helpCategory, searchHelp } from '@talentflow/help';
import { Search } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import { Input } from '@/components/ui/input';

/** The in-app help centre: search over the article index, then the categories. */
export function HelpIndex() {
  const [query, setQuery] = useState('');
  const results = useMemo(() => (query.trim() ? searchHelp(query) : null), [query]);

  return (
    <div className="space-y-8">
      <div className="relative max-w-xl">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          type="search"
          aria-label="Search help articles"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={`Search ${HELP_ARTICLES.length} articles`}
          className="h-11 pl-9"
          autoFocus
        />
      </div>

      {results ? (
        results.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border" data-testid="help-results">
            {results.map((article) => (
              <li key={article.slug}>
                <Link href={`/help/${article.slug}`} className="block px-4 py-3 hover:bg-accent">
                  <span className="font-medium">{article.title}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{helpCategory(article.category).title}</span>
                  <span className="mt-0.5 block text-sm text-muted-foreground">{article.summary}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            Nothing matches “{query.trim()}”. Try fewer words, or ask us from <strong>Help → Contact support</strong>.
          </p>
        )
      ) : (
        <div className="grid gap-8 md:grid-cols-2 xl:grid-cols-3">
          {HELP_CATEGORIES.map((category) => (
            <section key={category.id} aria-labelledby={`help-cat-${category.id}`}>
              <h2 id={`help-cat-${category.id}`} className="font-semibold">
                {category.title}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">{category.description}</p>
              <ul className="mt-3 space-y-1.5">
                {articlesInCategory(category.id).map((article) => (
                  <li key={article.slug}>
                    <Link href={`/help/${article.slug}`} className="text-sm text-primary hover:underline">
                      {article.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
