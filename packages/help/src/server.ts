import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import matter from 'gray-matter';

import { HELP_ARTICLES, type HelpArticle } from './index';

export * from './index';

export interface HelpArticleWithBody extends HelpArticle {
  /** MDX source, front matter removed. */
  body: string;
  /** ISO date the article was last checked against the product. */
  updated: string;
}

/**
 * Build-time only: reads `content/<slug>.mdx`. Both apps render help pages
 * statically (`generateStaticParams`), so this never runs in a browser or on a
 * request path.
 */
export function helpContentDir(): string {
  const candidates = [
    process.env.HELP_CONTENT_DIR,
    safeModuleDir() ? join(safeModuleDir()!, '..', 'content') : undefined,
    join(process.cwd(), '..', '..', 'packages', 'help', 'content'),
    join(process.cwd(), 'packages', 'help', 'content'),
  ].filter((value): value is string => Boolean(value));
  const found = candidates.find((dir) => existsSync(join(dir, 'contact-support.mdx')));
  if (!found) throw new Error(`Help content not found; looked in ${candidates.join(', ')}`);
  return found;
}

export function helpArticleFiles(): string[] {
  return readdirSync(helpContentDir())
    .filter((file) => file.endsWith('.mdx'))
    .map((file) => file.replace(/\.mdx$/, ''));
}

export function loadHelpArticle(slug: string): HelpArticleWithBody | undefined {
  const article = HELP_ARTICLES.find((entry) => entry.slug === slug);
  if (!article) return undefined;
  const { data, content } = matter(readFileSync(join(helpContentDir(), `${slug}.mdx`), 'utf8'));
  const front = data as { title?: string; updated?: string };
  if (front.title && front.title !== article.title) {
    throw new Error(`Help article ${slug}: front-matter title "${front.title}" differs from the catalogue`);
  }
  return { ...article, body: content, updated: front.updated ?? '2026-12-24' };
}

export function loadHelpArticles(): HelpArticleWithBody[] {
  return HELP_ARTICLES.map((article) => loadHelpArticle(article.slug)!);
}

function safeModuleDir(): string | undefined {
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch {
    return undefined;
  }
}
