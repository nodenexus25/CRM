import {
  Ban,
  KeyRound,
  Plug,
  BarChart3,
  BriefcaseBusiness,
  Building2,
  CalendarClock,
  Coins,
  CircleCheckBig,
  ClipboardList,
  GitBranch,
  Handshake,
  LayoutDashboard,
  ListChecks,
  Mail,
  MailX,
  type LucideIcon,
  Settings2,
  ServerCrash,
  ShieldCheck,
  Sparkles,
  Globe,
  Target,
  Trophy,
  Upload,
  UserCog,
  UserRound,
  UsersRound,
  CreditCard,
  DatabaseBackup,
  LockKeyhole,
  Building,
  Inbox,
  LifeBuoy,
  Flag,
  Gauge,
  Layers,
  Megaphone,
  Wrench,
} from 'lucide-react';

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Unlocks when the user holds **any** of these permissions. Empty = everyone. */
  permissions?: readonly string[];
  /** Phase this surface ships in — later phases render a "coming soon" screen. */
  phase?: number;
  /** Platform super admins only; no workspace permission unlocks it. */
  superAdminOnly?: boolean;
}

export interface NavSection {
  label: string;
  items: readonly NavItem[];
}

/**
 * Single source of truth for the sidebar, the Cmd+K palette and the breadcrumb
 * labels, so a route can never be reachable from one surface but not another.
 */
export const NAV_SECTIONS: readonly NavSection[] = [
  {
    label: 'Overview',
    items: [
      { label: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
      { label: 'Tasks', href: '/tasks', icon: CircleCheckBig, permissions: ['task:read'] },
      { label: 'Goals', href: '/goals', icon: Trophy, permissions: ['goal:read', 'goal:manage'], phase: 4 },
    ],
  },
  {
    label: 'Recruiting',
    items: [
      {
        label: 'Jobs',
        href: '/jobs',
        icon: BriefcaseBusiness,
        permissions: ['job:read_all', 'job:read_own'],
        phase: 2,
      },
      {
        label: 'Candidates',
        href: '/candidates',
        icon: UserRound,
        permissions: ['candidate:read_all', 'candidate:read_own'],
        phase: 2,
      },
      {
        label: 'Submissions',
        href: '/submissions',
        icon: ClipboardList,
        permissions: ['application:read_all', 'application:read_own'],
        phase: 3,
      },
      {
        label: 'Interviews',
        href: '/interviews',
        icon: CalendarClock,
        permissions: ['interview:read'],
        phase: 3,
      },
      {
        label: 'Placements',
        href: '/placements',
        icon: Handshake,
        permissions: ['placement:read_all', 'placement:read_own'],
        phase: 3,
      },
    ],
  },
  {
    label: 'Clients',
    items: [
      {
        label: 'Clients',
        href: '/clients',
        icon: Building2,
        permissions: ['client:read_all', 'client:read_own'],
        phase: 3,
      },
      { label: 'Deals', href: '/deals', icon: Target, permissions: ['deal:read'], phase: 4 },
    ],
  },
  {
    label: 'Administration',
    items: [
      { label: 'Users', href: '/users', icon: UsersRound, permissions: ['user:read'] },
      { label: 'Teams', href: '/teams', icon: UserCog, permissions: ['user:read'] },
      { label: 'Roles & permissions', href: '/roles', icon: ShieldCheck, permissions: ['role:read'] },
      {
        label: 'Pipeline stages',
        href: '/settings/pipeline',
        icon: GitBranch,
        permissions: ['pipeline:read'],
      },
      {
        label: 'Rejection reasons',
        href: '/settings/rejection-reasons',
        icon: Ban,
        permissions: ['pipeline:read'],
      },
      {
        label: 'Email templates',
        href: '/settings/email-templates',
        icon: Mail,
        permissions: ['email:template_read'],
      },
      {
        label: 'Email suppressions',
        href: '/settings/email-opt-outs',
        icon: MailX,
        permissions: ['email:send'],
        phase: 4,
      },
      {
        label: 'Goals',
        href: '/settings/goals',
        icon: Trophy,
        permissions: ['goal:manage'],
        phase: 4,
      },
      {
        label: 'Currency',
        href: '/settings/currency',
        icon: Coins,
        permissions: ['exchange_rate:manage', 'report:revenue'],
        phase: 4,
      },
      {
        label: 'Bulk operations',
        href: '/settings/bulk-operations',
        icon: ListChecks,
        permissions: [
          'candidate:bulk_update',
          'candidate:delete',
          'candidate:export',
          'application:create',
          'list:manage',
          'job:bulk_update',
          'job:assign',
          'candidate:read_all',
        ],
      },
      {
        label: 'Import data',
        href: '/settings/imports',
        icon: Upload,
        permissions: [
          'import:create',
          'candidate:import',
          'candidate:create',
          'client:create',
          'job:create',
          'contact:create',
        ],
      },
      { label: 'Workspace', href: '/settings/workspace', icon: Settings2, permissions: ['tenant:read'] },
      {
        label: 'Security policy',
        href: '/settings/security-policy',
        icon: LockKeyhole,
        permissions: ['tenant:manage_settings'],
        phase: 5,
      },
      {
        label: 'AI',
        href: '/settings/ai',
        icon: Sparkles,
        permissions: ['tenant:read'],
        phase: 6,
      },
      {
        label: 'Careers page',
        href: '/settings/careers',
        icon: Globe,
        permissions: ['tenant:read'],
        phase: 6,
      },
      {
        label: 'Integrations',
        href: '/settings/integrations',
        icon: Plug,
        phase: 6,
      },
      {
        label: 'API & webhooks',
        href: '/settings/api',
        icon: KeyRound,
        phase: 6,
      },
      {
        label: 'Data & privacy',
        href: '/settings/data',
        icon: DatabaseBackup,
        permissions: ['tenant:manage_settings', 'audit:read', 'tenant:delete'],
        phase: 5,
      },
      {
        label: 'Plan & billing',
        href: '/settings/billing',
        icon: CreditCard,
        permissions: ['billing:read', 'billing:manage'],
        phase: 5,
      },
    ],
  },
  {
    label: 'Insights',
    items: [
      {
        label: 'Reports',
        href: '/reports',
        icon: BarChart3,
        permissions: ['report:view_own', 'report:view_team', 'report:view_all'],
        phase: 4,
      },
    ],
  },
  {
    label: 'Platform',
    items: [
      { label: 'Console', href: '/admin', icon: Gauge, superAdminOnly: true },
      { label: 'Workspaces', href: '/admin/tenants', icon: Building, superAdminOnly: true },
      { label: 'Leads', href: '/admin/leads', icon: Inbox, superAdminOnly: true },
      { label: 'Support tickets', href: '/admin/support', icon: LifeBuoy, superAdminOnly: true },
      { label: 'Feature flags', href: '/admin/flags', icon: Flag, superAdminOnly: true },
      { label: 'Queues', href: '/admin/queues', icon: Layers, superAdminOnly: true },
      { label: 'Failed jobs', href: '/admin/failed-jobs', icon: ServerCrash, superAdminOnly: true },
      { label: 'Announcements', href: '/admin/announcements', icon: Megaphone, superAdminOnly: true },
      { label: 'Maintenance', href: '/admin/maintenance', icon: Wrench, superAdminOnly: true },
    ],
  },
] as const;

/** Whether the current user may see a nav item (sidebar and Cmd+K share this). */
export function canSeeNavItem(
  item: NavItem,
  has: (permission: string) => boolean,
  isSuperAdmin: boolean,
): boolean {
  if (item.superAdminOnly) return isSuperAdmin;
  return !item.permissions?.length || item.permissions.some((permission) => has(permission));
}

export const NAV_ITEMS: readonly NavItem[] = NAV_SECTIONS.flatMap((section) => section.items);

/** Longest-prefix match so `/settings/workspace` resolves to its own item. */
export function findNavItem(pathname: string): NavItem | undefined {
  return [...NAV_ITEMS]
    .sort((a, b) => b.href.length - a.href.length)
    .find((item) => pathname === item.href || pathname.startsWith(`${item.href}/`));
}

/** Breadcrumb trail for the current path, from the sidebar hierarchy. */
export function breadcrumbsFor(pathname: string): { label: string; href?: string }[] {
  const crumbs: { label: string; href?: string }[] = [];
  const item = findNavItem(pathname);
  if (item) crumbs.push({ label: item.label, href: item.href });

  const segments = pathname.split('/').filter(Boolean).slice(1);
  for (const segment of segments) {
    crumbs.push({ label: humanizeSegment(segment) });
  }
  return crumbs;
}

function humanizeSegment(segment: string): string {
  return segment
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
