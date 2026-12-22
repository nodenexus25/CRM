import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Pure helpers for email engagement tracking (Phase 4, Module 1a).
 *
 * A tracked message carries one unguessable token. Opens load a 1×1 pixel,
 * clicks go through a redirect whose destination is HMAC-signed with the token
 * (so the endpoint can never be used as an open redirect), and an unsubscribe
 * link leads to a confirmation page. Nothing here touches the database.
 */

export interface TrackingLinks {
  /** e.g. `https://api.example.com/api/v1` — no trailing slash. */
  baseUrl: string;
  token: string;
  secret: string;
}

export function generateTrackingToken(): string {
  return randomBytes(24).toString('base64url');
}

export function signDestination(secret: string, token: string, url: string): string {
  return createHmac('sha256', secret).update(`${token}\n${url}`).digest('base64url');
}

export function verifyDestination(secret: string, token: string, url: string, signature: string): boolean {
  const expected = Buffer.from(signDestination(secret, token, url));
  const provided = Buffer.from(signature);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

/** Only absolute web URLs are ever tracked or redirected to. */
export function isTrackableUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function pixelUrl(links: TrackingLinks): string {
  return `${links.baseUrl}/t/o/${links.token}.gif`;
}

export function clickUrl(links: TrackingLinks, destination: string): string {
  const signature = signDestination(links.secret, links.token, destination);
  return `${links.baseUrl}/t/c/${links.token}?u=${encodeURIComponent(destination)}&s=${signature}`;
}

export function unsubscribeUrl(links: TrackingLinks): string {
  return `${links.baseUrl}/t/u/${links.token}`;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)]/g;

/** Minimal HTML rendering of a plain-text body: escaped, linkified, line breaks kept. */
export function textToHtml(text: string): string {
  const escaped = escapeHtml(text);
  const linked = escaped.replace(URL_IN_TEXT, (url) => `<a href="${url}">${url}</a>`);
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;white-space:normal">${linked.replace(/\r?\n/g, '<br>')}</div>`;
}

const HREF = /(<a\b[^>]*?\bhref\s*=\s*)(["'])(.*?)\2/gi;

/**
 * Rewrites every trackable `href` through the click redirect, appends the
 * unsubscribe footer and the open pixel. Links that are already tracking links
 * are left alone, so applying this twice is harmless.
 */
export function applyTracking(html: string, links: TrackingLinks): string {
  const rewritten = html.replace(HREF, (match, prefix: string, quote: string, rawHref: string) => {
    const href = decodeEntities(rawHref.trim());
    if (!isTrackableUrl(href) || href.startsWith(`${links.baseUrl}/t/`)) return match;
    return `${prefix}${quote}${escapeHtml(clickUrl(links, href))}${quote}`;
  });

  const footer =
    `<p style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#888;margin-top:24px">` +
    `Don't want these emails? <a href="${escapeHtml(unsubscribeUrl(links))}">Unsubscribe</a>.</p>`;
  const pixel = `<img src="${escapeHtml(pixelUrl(links))}" width="1" height="1" alt="" style="display:none">`;

  if (/<\/body>/i.test(rewritten)) {
    return rewritten.replace(/<\/body>/i, `${footer}${pixel}</body>`);
  }
  return `${rewritten}${footer}${pixel}`;
}

export function appendTextUnsubscribe(text: string, links: TrackingLinks): string {
  return `${text}\n\n--\nUnsubscribe: ${unsubscribeUrl(links)}`;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/** 1×1 transparent GIF. */
export const TRANSPARENT_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);
