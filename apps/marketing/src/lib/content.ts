import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import matter from 'gray-matter';

/**
 * MDX content under `content/` (blog, changelog, legal). Read at build time
 * only: the site is a static export, so these run in `next build`, never in
 * the browser.
 */
const ROOT = join(process.cwd(), 'content');

export interface Entry<T> {
  slug: string;
  meta: T;
  body: string;
}

export interface PostMeta {
  title: string;
  description: string;
  date: string;
  author: string;
  draft?: boolean;
}

export interface ChangelogMeta {
  title: string;
  date: string;
  version?: string;
}

export interface LegalMeta {
  title: string;
  description: string;
  /** `draft` until a lawyer has reviewed it: shown with a banner, never indexed. */
  status: 'draft' | 'reviewed';
  updated: string;
}

function read<T>(folder: string): Entry<T>[] {
  const dir = join(ROOT, folder);
  return readdirSync(dir)
    .filter((file) => file.endsWith('.mdx'))
    .map((file) => {
      const { data, content } = matter(readFileSync(join(dir, file), 'utf8'));
      return { slug: file.replace(/\.mdx$/, ''), meta: data as T, body: content };
    });
}

const byDateDesc = <T extends { date: string }>(a: Entry<T>, b: Entry<T>) => b.meta.date.localeCompare(a.meta.date);

export function posts(): Entry<PostMeta>[] {
  return read<PostMeta>('blog')
    .filter((post) => !post.meta.draft || process.env.MARKETING_SHOW_DRAFTS === 'true')
    .sort(byDateDesc);
}

export function post(slug: string): Entry<PostMeta> | undefined {
  return posts().find((entry) => entry.slug === slug);
}

export function changelog(): Entry<ChangelogMeta>[] {
  return read<ChangelogMeta>('changelog').sort(byDateDesc);
}

export function legalDocs(): Entry<LegalMeta>[] {
  return read<LegalMeta>('legal').sort((a, b) => a.meta.title.localeCompare(b.meta.title));
}

export function legalDoc(slug: string): Entry<LegalMeta> | undefined {
  return legalDocs().find((entry) => entry.slug === slug);
}

export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso));
}
