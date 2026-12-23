import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import Handlebars from 'handlebars';

/**
 * Renders the transactional email set (Phase 5 / Module 8).
 *
 * Every template is a body wrapped in `partials/layout.hbs`:
 *
 *     {{#*inline "footer"}}Why you get this…{{/inline}}
 *     {{#> layout}} …body… {{/layout}}
 *
 * The layout carries the header (the workspace's logo and colour for emails
 * about workspace work, TalentFlow's for account, billing and security mail),
 * a hidden preheader, the footer slot and the copyright line. `{{#button url}}`
 * draws a call-to-action in the brand colour. Each message also gets a
 * plain-text part derived from the HTML, so text-only clients and spam
 * filters see the same words.
 */

export const TEMPLATE_DIR = join(__dirname, 'templates');

export interface EmailBrand {
  /** Shown in the header when there is no logo, and as the logo's alt text. */
  name: string;
  logoUrl: string | null;
  /** `#RRGGBB`; anything else falls back to the TalentFlow indigo. */
  color: string;
  /** True for a workspace's own branding: the header adds "via TalentFlow". */
  isWorkspace: boolean;
}

export const DEFAULT_BRAND_COLOR = '#4F46E5';

export interface RenderedEmail {
  html: string;
  text: string;
}

const engine = Handlebars.create();
const cache = new Map<string, Handlebars.TemplateDelegate>();
let partialsLoaded = false;

function loadPartials(): void {
  if (partialsLoaded) return;
  const dir = join(TEMPLATE_DIR, 'partials');
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.hbs'))) {
    engine.registerPartial(file.replace(/\.hbs$/, ''), readFileSync(join(dir, file), 'utf8'));
  }
  partialsLoaded = true;
}

/** `{{#button url}}Label{{/button}}`: a bulletproof, brand-coloured link button. */
engine.registerHelper('button', function button(this: Record<string, unknown>, url: unknown, options: Handlebars.HelperOptions) {
  const brand = (options.data?.root?.brand ?? {}) as Partial<EmailBrand>;
  const color = safeColor(brand.color);
  const href = engine.escapeExpression(String(url ?? ''));
  const label = options.fn(this).trim();
  return new engine.SafeString(
    `<a href="${href}" style="display:inline-block;padding:11px 20px;border-radius:8px;background:${color};color:${readableOn(color)};font-size:15px;font-weight:600;text-decoration:none;">${label}</a>`,
  );
});

/** `(concat a b …)`: joins strings, for URLs built from `appUrl`. */
engine.registerHelper('concat', (...args: unknown[]) => args.slice(0, -1).map((value) => String(value ?? '')).join(''));

/** `{{brandColor}}`: the sanitised brand colour, for inline link styles. */
engine.registerHelper('brandColor', function brandColor(options: Handlebars.HelperOptions) {
  const brand = (options.data?.root?.brand ?? {}) as Partial<EmailBrand>;
  return safeColor(brand.color);
});

export function renderEmail(template: string, context: Record<string, unknown>): RenderedEmail {
  loadPartials();
  let compiled = cache.get(template);
  if (!compiled) {
    compiled = engine.compile(readFileSync(join(TEMPLATE_DIR, `${template}.hbs`), 'utf8'), { strict: false });
    cache.set(template, compiled);
  }
  const brand = normaliseBrand(context.brand as Partial<EmailBrand> | undefined, String(context.appName ?? 'TalentFlow'));
  const html = compiled({ ...context, brand });
  return { html, text: htmlToText(html) };
}

export function normaliseBrand(brand: Partial<EmailBrand> | undefined, appName: string): EmailBrand {
  return {
    name: brand?.name?.trim() || appName,
    logoUrl: brand?.logoUrl && /^https?:\/\//i.test(brand.logoUrl) ? brand.logoUrl : null,
    color: safeColor(brand?.color),
    isWorkspace: Boolean(brand?.isWorkspace),
  };
}

function safeColor(value: unknown): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : DEFAULT_BRAND_COLOR;
}

/** White text unless the brand colour is light enough that dark text reads better (WCAG luminance). */
export function readableOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const channel = parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.45 ? '#111827' : '#FFFFFF';
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ', copy: '©', '#x3D': '=', '#x60': '`' };

/**
 * A readable plain-text part from our own templates' HTML: links become
 * `label (url)`, blocks become paragraphs, hidden preheaders are dropped.
 * Not a general HTML converter; it only has to handle what the layout emits.
 */
export function htmlToText(html: string): string {
  let text = html
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+data-preheader[^>]*>[\s\S]*?<\/[a-z]+>/gi, '')
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, '$1')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_match, href: string, inner: string) => {
      const label = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      const url = decodeEntities(href);
      if (!label || decodeEntities(label) === url) return url;
      return `${label} (${url})`;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h1|h2|h3|tr|table|div|li)>/gi, '\n\n')
    .replace(/<\/td>/gi, '  ')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '');
  text = decodeEntities(text);
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeEntities(value: string): string {
  return value.replace(/&(#?[a-z0-9]+);/gi, (match, name: string) => {
    if (ENTITIES[name] !== undefined) return ENTITIES[name]!;
    if (/^#\d+$/.test(name)) return String.fromCharCode(Number(name.slice(1)));
    if (/^#x[0-9a-f]+$/i.test(name)) return String.fromCharCode(parseInt(name.slice(2), 16));
    return match;
  });
}
