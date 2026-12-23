/**
 * The TalentFlow help centre (Phase 5 / Module 8).
 *
 * This entry point is browser-safe: it carries the article index only (titles,
 * summaries, categories and the app screens each article explains), so the
 * in-app help menu can offer "Help for this page" without loading any article
 * text. Article bodies are MDX files in `content/`, read at build time through
 * `@talentflow/help/server`.
 */

export type HelpCategoryId =
  | 'getting-started'
  | 'recruiting'
  | 'clients-revenue'
  | 'reports'
  | 'billing'
  | 'security'
  | 'support';

export interface HelpCategory {
  id: HelpCategoryId;
  title: string;
  description: string;
}

export interface HelpArticle {
  slug: string;
  title: string;
  /** One sentence: shown in lists and search results, and used as the meta description. */
  summary: string;
  category: HelpCategoryId;
  /**
   * App routes this article explains. A route matches itself and anything
   * below it (`/jobs` matches `/jobs/abc`); the longest match wins.
   */
  appPaths: readonly string[];
  /** Extra words people search with that do not appear in the title. */
  keywords: readonly string[];
}

export const HELP_CATEGORIES: readonly HelpCategory[] = [
  { id: 'getting-started', title: 'Getting started', description: 'Set up the workspace, bring your team and your data.' },
  { id: 'recruiting', title: 'Recruiting', description: 'Jobs, candidates, pipelines, submissions and interviews.' },
  { id: 'clients-revenue', title: 'Clients and revenue', description: 'Clients, deals, placements, tasks and email.' },
  { id: 'reports', title: 'Dashboards and reports', description: 'Dashboards, reports, exports and goals.' },
  { id: 'billing', title: 'Plans and billing', description: 'Trials, plans, payments and GST invoices.' },
  { id: 'security', title: 'Security and privacy', description: 'Two-factor sign-in, workspace policy, exports and erasure.' },
  { id: 'support', title: 'Getting help', description: 'Contact the team and report a problem.' },
];

export const HELP_ARTICLES: readonly HelpArticle[] = [
  // Getting started
  {
    slug: 'set-up-your-workspace',
    title: 'Set up your workspace',
    summary: 'Sign up, confirm your email and work through the onboarding wizard and getting-started checklist.',
    category: 'getting-started',
    appPaths: ['/onboarding', '/dashboard', '/settings/workspace'],
    keywords: ['signup', 'onboarding', 'wizard', 'checklist', 'logo', 'timezone', 'subdomain'],
  },
  {
    slug: 'invite-your-team',
    title: 'Invite your team',
    summary: 'Add recruiters and managers, put them in teams, and understand how seats are counted.',
    category: 'getting-started',
    appPaths: ['/users', '/teams'],
    keywords: ['invite', 'users', 'members', 'seats', 'teams', 'deactivate'],
  },
  {
    slug: 'roles-and-permissions',
    title: 'Roles and permissions',
    summary: 'Choose what each role can see and change, down to "own records only".',
    category: 'getting-started',
    appPaths: ['/roles'],
    keywords: ['rbac', 'access', 'admin', 'recruiter', 'own records', 'scope'],
  },
  {
    slug: 'import-your-data',
    title: 'Import candidates, clients and jobs',
    summary: 'Bring data in from a spreadsheet or your old ATS, with column presets and a preview before anything is written.',
    category: 'getting-started',
    appPaths: ['/settings/imports'],
    keywords: ['csv', 'excel', 'migration', 'zoho', 'ceipal', 'manatal', 'jobdiva', 'bullhorn', 'spreadsheet'],
  },
  {
    slug: 'sample-data',
    title: 'Try TalentFlow with sample data',
    summary: 'Load a realistic sample desk to explore, then remove it in one click before you go live.',
    category: 'getting-started',
    appPaths: [],
    keywords: ['demo', 'sample', 'test data', 'remove sample'],
  },

  // Recruiting
  {
    slug: 'create-and-manage-jobs',
    title: 'Create and manage jobs',
    summary: 'Open a requirement, assign recruiters, and hold, reopen or close it with a reason.',
    category: 'recruiting',
    appPaths: ['/jobs'],
    keywords: ['requirement', 'opening', 'position', 'job order', 'bill rate', 'pay rate', 'clone'],
  },
  {
    slug: 'pipeline-stages',
    title: 'Pipeline stages and rejection reasons',
    summary: 'Set the stages candidates move through, per workspace or per job, and the reasons you reject with.',
    category: 'recruiting',
    appPaths: ['/settings/pipeline', '/settings/rejection-reasons', '/applications'],
    keywords: ['kanban', 'stages', 'workflow', 'reject', 'drag and drop'],
  },
  {
    slug: 'add-candidates-and-resumes',
    title: 'Add candidates and résumés',
    summary: 'Upload résumés to build profiles, review what was parsed, and merge duplicates.',
    category: 'recruiting',
    appPaths: ['/candidates'],
    keywords: ['resume', 'cv', 'parse', 'duplicate', 'merge', 'profile', 'hotlist', 'talent pool'],
  },
  {
    slug: 'search-and-saved-views',
    title: 'Search, filters and saved views',
    summary: 'Find people again with full-text and Boolean search, and save the filters your desk uses every day.',
    category: 'recruiting',
    appPaths: ['/search'],
    keywords: ['boolean', 'and or not', 'command palette', 'ctrl k', 'filter', 'saved search'],
  },
  {
    slug: 'submit-candidates-to-clients',
    title: 'Submit candidates to a client',
    summary: 'Send a branded shortlist with contact details hidden, and record the client’s feedback.',
    category: 'recruiting',
    appPaths: ['/submissions'],
    keywords: ['submission', 'shortlist', 'branded resume', 'hide contact', 'client feedback'],
  },
  {
    slug: 'schedule-interviews',
    title: 'Schedule interviews and collect feedback',
    summary: 'Book rounds in the right time zone, invite interviewers and record structured feedback.',
    category: 'recruiting',
    appPaths: ['/interviews'],
    keywords: ['interview', 'round', 'timezone', 'feedback', 'rating', 'invite'],
  },

  // Clients and revenue
  {
    slug: 'clients-contacts-and-deals',
    title: 'Clients, contacts and deals',
    summary: 'Keep accounts and hiring managers in one place, and track the clients you are still winning.',
    category: 'clients-revenue',
    appPaths: ['/clients', '/deals'],
    keywords: ['account', 'company', 'contact', 'hiring manager', 'business development', 'bd', 'deal'],
  },
  {
    slug: 'offers-and-placements',
    title: 'Offers and placements',
    summary: 'Record an offer, turn it into a placement with fee or margin, and split the credit.',
    category: 'clients-revenue',
    appPaths: ['/placements'],
    keywords: ['offer', 'placement', 'fee', 'margin', 'commission', 'split', 'guarantee'],
  },
  {
    slug: 'tasks-and-my-day',
    title: 'Tasks, reminders and My Day',
    summary: 'Plan follow-ups with due dates and reminders, and start each morning from one list.',
    category: 'clients-revenue',
    appPaths: ['/tasks'],
    keywords: ['task', 'reminder', 'follow up', 'to do', 'my day', 'activity', 'call log'],
  },
  {
    slug: 'email-and-templates',
    title: 'Email, templates and opt-outs',
    summary: 'Send email from a record, reuse templates with merge fields, and respect unsubscribes.',
    category: 'clients-revenue',
    appPaths: ['/settings/email-templates', '/settings/email-opt-outs'],
    keywords: ['email', 'template', 'merge field', 'bulk email', 'unsubscribe', 'bounce', 'suppression', 'tracking'],
  },

  // Reports
  {
    slug: 'dashboards',
    title: 'Dashboards and TV mode',
    summary: 'Use the role dashboards, build your own, and put a live leaderboard on the office screen.',
    category: 'reports',
    appPaths: ['/dashboard', '/tv'],
    keywords: ['dashboard', 'widget', 'kpi', 'tv', 'leaderboard', 'display'],
  },
  {
    slug: 'reports-and-exports',
    title: 'Reports, the report builder and scheduled emails',
    summary: 'Run the standard reports, build your own, export them, and email them on a schedule.',
    category: 'reports',
    appPaths: ['/reports'],
    keywords: ['report', 'builder', 'export', 'csv', 'excel', 'pdf', 'schedule', 'time to fill', 'funnel'],
  },
  {
    slug: 'goals-and-targets',
    title: 'Goals and targets',
    summary: 'Set monthly targets per recruiter or team and see who is on pace.',
    category: 'reports',
    appPaths: ['/goals', '/settings/goals'],
    keywords: ['goal', 'target', 'quota', 'pace', 'kpi'],
  },

  // Billing
  {
    slug: 'plans-and-trials',
    title: 'Plans, trials and limits',
    summary: 'What the trial includes, how plan limits work and what happens when you reach one.',
    category: 'billing',
    appPaths: ['/settings/billing'],
    keywords: ['plan', 'trial', 'limit', 'starter', 'growth', 'pro', 'enterprise', 'add-on', 'usage', 'seats'],
  },
  {
    slug: 'payments-and-gst-invoices',
    title: 'Payments and GST invoices',
    summary: 'Pay by card or UPI AutoPay, add your GSTIN, and download invoices.',
    category: 'billing',
    appPaths: [],
    keywords: ['payment', 'upi', 'card', 'razorpay', 'stripe', 'gst', 'gstin', 'invoice', 'receipt', 'failed payment'],
  },
  {
    slug: 'change-or-cancel-your-plan',
    title: 'Change or cancel your plan',
    summary: 'Upgrade, downgrade, change seats, cancel and come back, and what happens to your data.',
    category: 'billing',
    appPaths: [],
    keywords: ['upgrade', 'downgrade', 'cancel', 'reactivate', 'seats', 'refund'],
  },

  // Security
  {
    slug: 'two-factor-authentication',
    title: 'Two-factor sign-in',
    summary: 'Turn on an authenticator app, keep your recovery codes safe, and manage signed-in devices.',
    category: 'security',
    appPaths: ['/settings/security', '/settings/profile'],
    keywords: ['2fa', 'mfa', 'totp', 'authenticator', 'recovery codes', 'sessions', 'sign out everywhere', 'password'],
  },
  {
    slug: 'workspace-security-policy',
    title: 'Workspace security policy',
    summary: 'Require 2FA, set password rules and session length, and restrict sign-in to office IPs.',
    category: 'security',
    appPaths: ['/settings/security-policy'],
    keywords: ['policy', 'ip allowlist', 'password policy', 'enforce 2fa', 'sso', 'session timeout', 'audit log'],
  },
  {
    slug: 'export-and-delete-data',
    title: 'Export, erase and delete data',
    summary: 'Export the whole workspace, erase a candidate on request, set retention rules, or delete the workspace.',
    category: 'security',
    appPaths: ['/settings/data'],
    keywords: ['gdpr', 'dpdp', 'export', 'erase', 'right to be forgotten', 'retention', 'delete workspace', 'backup'],
  },

  // Support
  {
    slug: 'contact-support',
    title: 'Contact support and report a problem',
    summary: 'Ask a question, report something broken, request an assisted migration and follow your requests.',
    category: 'support',
    appPaths: ['/support'],
    keywords: ['help', 'support', 'bug', 'problem', 'ticket', 'contact', 'migration'],
  },
];

export function helpArticle(slug: string): HelpArticle | undefined {
  return HELP_ARTICLES.find((article) => article.slug === slug);
}

export function helpCategory(id: HelpCategoryId): HelpCategory {
  return HELP_CATEGORIES.find((category) => category.id === id)!;
}

export function articlesInCategory(id: HelpCategoryId): HelpArticle[] {
  return HELP_ARTICLES.filter((article) => article.category === id);
}

/**
 * Articles that explain the screen at `pathname`, best match first. A route in
 * `appPaths` matches itself and anything below it; longer routes rank higher,
 * so `/settings/security-policy` beats a hypothetical `/settings`.
 */
export function articlesForPath(pathname: string): HelpArticle[] {
  const path = normalisePath(pathname);
  const scored: { article: HelpArticle; score: number }[] = [];
  for (const article of HELP_ARTICLES) {
    let best = -1;
    for (const route of article.appPaths) {
      if (path === route || path.startsWith(`${route}/`)) best = Math.max(best, route.length);
    }
    if (best >= 0) scored.push({ article, score: best });
  }
  return scored.sort((a, b) => b.score - a.score).map((entry) => entry.article);
}

/**
 * A plain, dependency-free search over titles, summaries and keywords. Every
 * word of the query must appear somewhere; title hits rank above the rest.
 */
export function searchHelp(query: string, articles: readonly HelpArticle[] = HELP_ARTICLES): HelpArticle[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...articles];
  const results: { article: HelpArticle; score: number }[] = [];
  for (const article of articles) {
    const title = article.title.toLowerCase();
    const rest = `${article.summary} ${article.keywords.join(' ')}`.toLowerCase();
    let score = 0;
    let matchedAll = true;
    for (const word of words) {
      if (title.includes(word)) score += 3;
      else if (rest.includes(word)) score += 1;
      else {
        matchedAll = false;
        break;
      }
    }
    if (matchedAll) results.push({ article, score });
  }
  return results.sort((a, b) => b.score - a.score).map((entry) => entry.article);
}

function normalisePath(pathname: string): string {
  const withoutQuery = pathname.split(/[?#]/)[0] ?? '/';
  const trimmed = withoutQuery.replace(/\/+$/, '');
  return trimmed || '/';
}
