import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import matter from 'gray-matter';

import { articlesForPath, HELP_ARTICLES, HELP_CATEGORIES, searchHelp } from './index';
import { helpArticleFiles, helpContentDir, loadHelpArticles } from './server';

describe('help catalogue', () => {
  it('has 25 articles, each in a known category, with a unique slug', () => {
    assert.equal(HELP_ARTICLES.length, 25);
    const slugs = new Set(HELP_ARTICLES.map((article) => article.slug));
    assert.equal(slugs.size, HELP_ARTICLES.length);
    const categories = new Set(HELP_CATEGORIES.map((category) => category.id));
    for (const article of HELP_ARTICLES) assert.ok(categories.has(article.category), article.slug);
    for (const category of HELP_CATEGORIES) {
      assert.ok(HELP_ARTICLES.some((article) => article.category === category.id), `empty category ${category.id}`);
    }
  });

  it('matches the MDX files one to one, with the same titles', () => {
    assert.deepEqual([...helpArticleFiles()].sort(), HELP_ARTICLES.map((article) => article.slug).sort());
    for (const article of HELP_ARTICLES) {
      const { data } = matter(readFileSync(join(helpContentDir(), `${article.slug}.mdx`), 'utf8'));
      assert.equal(data.title, article.title, article.slug);
      assert.match(String(data.updated), /^\d{4}-\d{2}-\d{2}$/, article.slug);
    }
  });

  it('links only to articles that exist', () => {
    const slugs = new Set(HELP_ARTICLES.map((article) => article.slug));
    for (const article of loadHelpArticles()) {
      for (const match of article.body.matchAll(/\]\(\/help\/([^/)#]+)\/?\)/g)) {
        assert.ok(slugs.has(match[1]!), `${article.slug} links to missing /help/${match[1]}/`);
      }
      assert.ok(!/\]\(\/(?!help\/)/.test(article.body), `${article.slug} links to an app or site path; use bold UI names instead`);
    }
  });

  it('uses only the MDX components both apps provide', () => {
    const allowed = new Set(['Company', 'SupportEmail', 'Note']);
    for (const article of loadHelpArticles()) {
      for (const match of article.body.matchAll(/<([A-Z][A-Za-z]*)/g)) {
        assert.ok(allowed.has(match[1]!), `${article.slug} uses <${match[1]}>`);
      }
    }
  });
});

describe('articlesForPath', () => {
  it('matches a route and anything below it, longest first', () => {
    assert.equal(articlesForPath('/jobs')[0]?.slug, 'create-and-manage-jobs');
    assert.equal(articlesForPath('/jobs/abc123?tab=pipeline')[0]?.slug, 'create-and-manage-jobs');
    assert.equal(articlesForPath('/settings/security-policy/')[0]?.slug, 'workspace-security-policy');
    assert.equal(articlesForPath('/settings/security')[0]?.slug, 'two-factor-authentication');
    assert.deepEqual(articlesForPath('/jobsearch'), []);
  });

  it('can return several articles for one screen', () => {
    const slugs = articlesForPath('/dashboard').map((article) => article.slug);
    assert.ok(slugs.includes('dashboards'));
    assert.ok(slugs.includes('set-up-your-workspace'));
  });
});

describe('searchHelp', () => {
  it('needs every word and ranks title hits first', () => {
    assert.equal(searchHelp('two-factor')[0]?.slug, 'two-factor-authentication');
    assert.equal(searchHelp('gstin')[0]?.slug, 'payments-and-gst-invoices');
    assert.equal(searchHelp('zoho')[0]?.slug, 'import-your-data');
    assert.deepEqual(searchHelp('gstin kanban'), []);
    assert.equal(searchHelp('').length, HELP_ARTICLES.length);
  });
});
