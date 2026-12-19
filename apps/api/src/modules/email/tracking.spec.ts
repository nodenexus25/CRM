import {
  applyTracking,
  clickUrl,
  isTrackableUrl,
  signDestination,
  textToHtml,
  verifyDestination,
  type TrackingLinks,
} from './tracking';

const links: TrackingLinks = { baseUrl: 'https://api.test/api/v1', token: 'tok123', secret: 's'.repeat(32) };

describe('email tracking helpers', () => {
  it('signs destinations so only the original URL verifies', () => {
    const signature = signDestination(links.secret, links.token, 'https://example.com/a');
    expect(verifyDestination(links.secret, links.token, 'https://example.com/a', signature)).toBe(true);
    expect(verifyDestination(links.secret, links.token, 'https://evil.test/a', signature)).toBe(false);
    expect(verifyDestination(links.secret, 'other', 'https://example.com/a', signature)).toBe(false);
    expect(verifyDestination(links.secret, links.token, 'https://example.com/a', 'short')).toBe(false);
  });

  it('tracks only http(s) links', () => {
    expect(isTrackableUrl('https://example.com')).toBe(true);
    expect(isTrackableUrl('mailto:a@b.test')).toBe(false);
    expect(isTrackableUrl('javascript:alert(1)')).toBe(false);
    expect(isTrackableUrl('/relative')).toBe(false);
  });

  it('rewrites links, appends unsubscribe + pixel, and is idempotent', () => {
    const html = '<p><a href="https://example.com/job?id=1&amp;x=2">Job</a> <a href="mailto:a@b.test">Mail</a></p>';
    const once = applyTracking(html, links);
    expect(once).toContain('/t/c/tok123?u=https%3A%2F%2Fexample.com%2Fjob%3Fid%3D1%26x%3D2');
    expect(once).toContain('href="mailto:a@b.test"');
    expect(once).toContain('/t/u/tok123');
    expect(once).toContain('/t/o/tok123.gif');
    const twice = applyTracking(once, links);
    expect(twice.match(/\/t\/c\//g)).toHaveLength(once.match(/\/t\/c\//g)?.length ?? 0);
    expect(clickUrl(links, 'https://example.com')).toContain('&s=');
  });

  it('places the footer before </body> when present', () => {
    const out = applyTracking('<html><body><p>Hi</p></body></html>', links);
    expect(out.indexOf('Unsubscribe')).toBeLessThan(out.indexOf('</body>'));
  });

  it('renders text as escaped, linkified HTML', () => {
    const html = textToHtml('Hi <b>Sam</b>\nSee https://example.com/x.');
    expect(html).toContain('&lt;b&gt;Sam&lt;/b&gt;');
    expect(html).toContain('<br>');
    expect(html).toContain('<a href="https://example.com/x">https://example.com/x</a>.');
  });
});
