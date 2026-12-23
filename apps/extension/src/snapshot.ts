/** What the extension reads from the page being viewed. Plain data: it crosses from the tab to the popup. */
export interface PageSnapshot {
  url: string;
  title: string;
  meta: Record<string, string>;
  /** Raw `application/ld+json` blocks (schema.org Person data on many profile pages). */
  jsonLd: string[];
  /** LinkedIn's visible top card, when the page is a LinkedIn profile. */
  linkedin: { name: string | null; headline: string | null; location: string | null } | null;
  mailto: string[];
  tel: string[];
  links: string[];
  /** The start of the page's visible text, for finding an email address. */
  text: string;
}

/**
 * Runs inside the tab (`chrome.scripting.executeScript`), so it must be
 * self-contained: no imports, no references to anything outside its body.
 * It only reads the page; it never changes it or sends anything anywhere.
 */
export function capturePageSnapshot(): PageSnapshot {
  const clip = (value: string | null | undefined, max: number) => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const meta: Record<string, string> = {};
  document.querySelectorAll('meta[property], meta[name]').forEach((element) => {
    const key = element.getAttribute('property') ?? element.getAttribute('name');
    const content = element.getAttribute('content');
    if (key && content && /^(og:|profile:|description$|author$|twitter:)/.test(key)) meta[key] = clip(content, 500);
  });

  const jsonLd: string[] = [];
  document.querySelectorAll('script[type="application/ld+json"]').forEach((element) => {
    if (jsonLd.length < 5) jsonLd.push((element.textContent ?? '').slice(0, 50_000));
  });

  const hrefs = (selector: string, prefix: string) =>
    Array.from(document.querySelectorAll<HTMLAnchorElement>(selector))
      .map((anchor) => decodeURIComponent((anchor.getAttribute('href') ?? '').slice(prefix.length)).split('?')[0] ?? '')
      .filter(Boolean)
      .slice(0, 10);

  let linkedin: PageSnapshot['linkedin'] = null;
  if (/(^|\.)linkedin\.com$/i.test(location.hostname)) {
    const top = document.querySelector('main section') ?? document;
    linkedin = {
      name: clip(top.querySelector('h1')?.textContent, 120) || null,
      headline: clip(top.querySelector('.text-body-medium')?.textContent, 300) || null,
      location: clip(top.querySelector('.text-body-small.inline, .pv-text-details__left-panel .text-body-small')?.textContent, 160) || null,
    };
  }

  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href^="http"]'))
    .map((anchor) => anchor.href)
    .filter((href) => /linkedin\.com\/in\/|github\.com\/[^/]+\/?$/i.test(href))
    .slice(0, 20);

  return {
    url: location.href,
    title: clip(document.title, 300),
    meta,
    jsonLd,
    linkedin,
    mailto: hrefs('a[href^="mailto:"]', 'mailto:'),
    tel: hrefs('a[href^="tel:"]', 'tel:'),
    links,
    text: clip(document.body?.innerText, 20_000),
  };
}
