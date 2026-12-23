import { randomBytes } from 'node:crypto';

import type { MailAddress, OutgoingMail } from './mailbox-provider';

/** Small RFC 5322 helpers for building outgoing mail and reading synced headers. */

/** Strips CR/LF so a value can never start a new header. */
function headerSafe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/** RFC 2047 encoded-word for anything outside printable ASCII. */
export function encodeHeader(value: string): string {
  const safe = headerSafe(value);
  return /^[\x20-\x7e]*$/.test(safe) ? safe : `=?UTF-8?B?${Buffer.from(safe, 'utf8').toString('base64')}?=`;
}

export function formatAddress(address: MailAddress): string {
  const email = headerSafe(address.address);
  if (!address.name) return email;
  const name = headerSafe(address.name);
  return /^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/["\\]/g, '')}" <${email}>` : `${encodeHeader(name)} <${email}>`;
}

function wrap76(base64: string): string {
  return base64.replace(/.{1,76}/g, (line) => `${line}\r\n`).trimEnd();
}

/**
 * A complete message (multipart/alternative when there is HTML), base64 bodies,
 * suitable for Gmail's `raw` upload. Microsoft takes JSON instead.
 */
export function buildRawMessage(mail: OutgoingMail, domain = 'talentflow.app'): string {
  const boundary = `tf_${randomBytes(12).toString('hex')}`;
  const lines: string[] = [
    `From: ${formatAddress(mail.from)}`,
    `To: ${mail.to.map(headerSafe).join(', ')}`,
  ];
  if (mail.cc.length) lines.push(`Cc: ${mail.cc.map(headerSafe).join(', ')}`);
  if (mail.bcc.length) lines.push(`Bcc: ${mail.bcc.map(headerSafe).join(', ')}`);
  if (mail.replyTo) lines.push(`Reply-To: ${headerSafe(mail.replyTo)}`);
  lines.push(`Subject: ${encodeHeader(mail.subject)}`);
  lines.push(`Message-ID: <${randomBytes(16).toString('hex')}@${domain}>`);
  lines.push(`Date: ${new Date().toUTCString()}`);
  if (mail.inReplyTo) {
    lines.push(`In-Reply-To: ${headerSafe(mail.inReplyTo)}`);
    lines.push(`References: ${headerSafe(mail.inReplyTo)}`);
  }
  for (const [name, value] of Object.entries(mail.headers)) {
    if (/^[A-Za-z0-9-]+$/.test(name)) lines.push(`${name}: ${headerSafe(value)}`);
  }
  lines.push('MIME-Version: 1.0');

  const text = wrap76(Buffer.from(mail.text, 'utf8').toString('base64'));
  if (!mail.html) {
    lines.push('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', text);
    return lines.join('\r\n');
  }
  const html = wrap76(Buffer.from(mail.html, 'utf8').toString('base64'));
  lines.push(
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    text,
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    html,
    `--${boundary}--`,
  );
  return lines.join('\r\n');
}

/** Decodes RFC 2047 encoded-words (B and Q) in a header value. */
export function decodeHeader(value: string): string {
  return value.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_match, _charset: string, encoding: string, data: string) => {
    if (encoding.toUpperCase() === 'B') return Buffer.from(data, 'base64').toString('utf8');
    const bytes = data.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_hex, code: string) => String.fromCharCode(parseInt(code, 16)));
    return Buffer.from(bytes, 'latin1').toString('utf8');
  });
}

/** `"Ada L" <ada@x.io>, bob@y.io` → addresses (lower-cased), names kept. Quoted commas are respected. */
export function parseAddressList(value: string | null | undefined): MailAddress[] {
  if (!value) return [];
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  let angle = 0;
  for (const char of decodeHeader(value)) {
    if (char === '"') quoted = !quoted;
    if (!quoted && char === '<') angle += 1;
    if (!quoted && char === '>') angle = Math.max(0, angle - 1);
    if (char === ',' && !quoted && angle === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);

  const out: MailAddress[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const angled = /^(.*)<([^<>\s]+@[^<>\s]+)>\s*$/.exec(trimmed);
    if (angled?.[2]) {
      const name = (angled[1] ?? '').trim().replace(/^"|"$/g, '').trim();
      out.push({ address: angled[2].toLowerCase(), name: name || null });
    } else if (/^[^\s@]+@[^\s@]+$/.test(trimmed)) {
      out.push({ address: trimmed.toLowerCase(), name: null });
    }
  }
  return out;
}

/** HTML → readable plain text, for timelines when a message has no text part. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
