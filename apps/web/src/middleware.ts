import { NextResponse, type NextRequest } from 'next/server';

import { env } from '@/lib/env';

/** Names match `COOKIE_NAMES` in the API config. */
const ACCESS_COOKIE = 'tf_at';
const REFRESH_COOKIE = 'tf_rt';

const PROTECTED_PREFIXES = [
  '/dashboard',
  '/jobs',
  '/candidates',
  '/clients',
  '/submissions',
  '/users',
  '/roles',
  '/teams',
  '/settings',
  '/deals',
  '/reports',
  '/goals',
  '/tv',
  '/admin',
  '/applications',
  '/interviews',
  '/placements',
  '/tasks',
  '/search',
  '/billing',
  '/onboarding',
  '/support',
] as const;

/** Platform staff sign-in (2FA always); public even though it lives under /admin. */
const PLATFORM_LOGIN_ROUTE = '/admin/login';

/** Signed-in users are bounced away from these. */
const GUEST_ONLY_ROUTES = ['/login', '/signup', '/w'] as const;

/** Sub-domains of the root domain that are not workspaces. */
const NON_WORKSPACE_SUBDOMAINS = new Set(['www', 'app', 'api', 'status', 'help', 'docs']);

/**
 * `acme.talentflow.app` → `acme`. Only a single label directly under the root
 * domain counts; anything else (the apex, `app.`, localhost) is no workspace.
 */
export function workspaceFromHost(host: string | null, rootDomain: string): string | null {
  if (!host) return null;
  const hostname = host.split(':')[0]!.toLowerCase();
  const root = rootDomain.toLowerCase();
  if (!hostname.endsWith(`.${root}`)) return null;
  const label = hostname.slice(0, -(root.length + 1));
  if (!label || label.includes('.') || NON_WORKSPACE_SUBDOMAINS.has(label)) return null;
  return /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(label) ? label : null;
}

function matchesPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * Edge guard for the workspace routes.
 *
 * This only checks that a session cookie is *present* — it cannot verify a
 * signature at the edge, and it must never be treated as authorisation. The
 * API re-authenticates and re-authorises every request; this exists so an
 * anonymous visitor gets a login screen instead of a shell that flashes empty
 * for a round trip.
 */
export function middleware(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const hasSessionCookie =
    Boolean(request.cookies.get(ACCESS_COOKIE)?.value) || Boolean(request.cookies.get(REFRESH_COOKIE)?.value);

  // The platform console's own sign-in sits under /admin but must be reachable signed out.
  const isPlatformLogin = pathname === PLATFORM_LOGIN_ROUTE;
  if (!hasSessionCookie && !isPlatformLogin && matchesPrefix(pathname, PROTECTED_PREFIXES)) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    if (pathname !== '/dashboard') {
      url.searchParams.set('next', `${pathname}${search}`);
    }
    return NextResponse.redirect(url);
  }

  // `{slug}.talentflow.app` serves the workspace's branded sign-in page at its
  // root and at /login; `/w/{slug}` is the same page without wildcard DNS
  // (local development, previews).
  const workspace = workspaceFromHost(request.headers.get('host'), env.rootDomain);
  if (workspace && !hasSessionCookie && (pathname === '/' || pathname === '/login')) {
    const url = request.nextUrl.clone();
    url.pathname = `/w/${workspace}`;
    return NextResponse.rewrite(url);
  }
  if (workspace && hasSessionCookie && pathname === '/') {
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard';
    url.search = '';
    return NextResponse.redirect(url);
  }

  if (hasSessionCookie && matchesPrefix(pathname, GUEST_ONLY_ROUTES)) {
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard';
    url.search = '';
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\..*).*)'],
};

/** Re-exported for tests and for `next.config` parity checks. */
export const ROUTE_GUARD = { PROTECTED_PREFIXES, GUEST_ONLY_ROUTES, rootDomain: env.rootDomain } as const;
