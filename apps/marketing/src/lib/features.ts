import {
  BadgeIndianRupee,
  BarChart3,
  Briefcase,
  CalendarClock,
  FileSpreadsheet,
  FileText,
  Handshake,
  KanbanSquare,
  ListChecks,
  Lock,
  Monitor,
  Search,
  Send,
  ShieldCheck,
  Target,
  Users,
  type LucideIcon,
} from 'lucide-react';

export interface Feature {
  icon: LucideIcon;
  title: string;
  body: string;
}

export interface FeatureGroup {
  id: string;
  title: string;
  intro: string;
  items: Feature[];
}

/**
 * What the product does, grouped the way a desk works. Every item is shipped
 * in the app today (Phases 1–5); nothing on the roadmap is listed here.
 */
export const FEATURE_GROUPS: readonly FeatureGroup[] = [
  {
    id: 'recruiting',
    title: 'Recruiting',
    intro: 'From a new requirement to a shortlist the client says yes to.',
    items: [
      { icon: Briefcase, title: 'Jobs and requirements', body: 'Openings, target dates, rates and the team on each job. Hold, reopen and close with a reason.' },
      { icon: Users, title: 'Candidate database', body: 'Résumés parsed into profiles, duplicates caught on email and phone, tags, notes and a full timeline.' },
      { icon: KanbanSquare, title: 'Pipelines per job', body: 'Drag candidates through your stages. Templates for contract, permanent and RPO desks.' },
      { icon: Search, title: 'Search that finds them again', body: 'Full-text and Boolean search across skills, titles and locations, with saved searches for the team.' },
      { icon: Send, title: 'Client submissions', body: 'Send a shortlist on your letterhead with contact details hidden, and log the client’s answer against each candidate.' },
      { icon: CalendarClock, title: 'Interviews and feedback', body: 'Schedule rounds, send invites, collect structured feedback, and see what is due today.' },
    ],
  },
  {
    id: 'business',
    title: 'Clients and revenue',
    intro: 'The agency side: clients, deals, placements and the money.',
    items: [
      { icon: Handshake, title: 'Clients, contacts and BD', body: 'Accounts, contacts and a business-development pipeline for the clients you are still winning.' },
      { icon: Target, title: 'Placements', body: 'Turn an accepted offer into a placement with fee or margin, start date and guarantee period.' },
      { icon: BadgeIndianRupee, title: 'Invoices with GST', body: 'Invoice placements in INR or USD. GST invoices with CGST/SGST or IGST, your GSTIN and SAC code.' },
      { icon: ListChecks, title: 'Tasks, goals and commissions', body: 'Follow-ups that do not slip, monthly targets per recruiter, and revenue splits per placement.' },
    ],
  },
  {
    id: 'insight',
    title: 'Reports',
    intro: 'Numbers the team trusts, without a weekly spreadsheet.',
    items: [
      { icon: BarChart3, title: 'Dashboards and report builder', body: 'Time-to-fill, submission-to-interview, source effectiveness and revenue by recruiter or client. Build your own.' },
      { icon: FileText, title: 'Scheduled reports', body: 'Any report emailed as PDF or Excel on a schedule, to the people who need it.' },
      { icon: Monitor, title: 'Office TV dashboards', body: 'A leaderboard on the office screen, refreshed live, signed in with a display link.' },
    ],
  },
  {
    id: 'trust',
    title: 'Security and control',
    intro: 'Your candidates’ data is your business. It is treated that way.',
    items: [
      { icon: Lock, title: 'Isolated workspaces', body: 'Row-level security in PostgreSQL keeps each agency’s data apart, under the application as well as in it.' },
      { icon: ShieldCheck, title: 'Roles, 2FA and audit', body: 'Editable roles down to “own records only”, two-factor sign-in, IP allowlists and a full audit log.' },
      { icon: FileSpreadsheet, title: 'Import and export', body: 'Bring data from spreadsheets or your old ATS with column presets; export everything, any time.' },
    ],
  },
];

export const HOME_FEATURES: readonly Feature[] = [
  FEATURE_GROUPS[0]!.items[2]!,
  FEATURE_GROUPS[0]!.items[4]!,
  FEATURE_GROUPS[1]!.items[1]!,
  FEATURE_GROUPS[1]!.items[2]!,
  FEATURE_GROUPS[2]!.items[0]!,
  FEATURE_GROUPS[3]!.items[0]!,
];
