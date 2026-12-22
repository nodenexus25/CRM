/**
 * Throw-away mailbox providers refused at signup (Phase 5 / Module 3).
 *
 * A trial workspace costs real money (AI credits, storage, email sending), so a
 * signup must come from an address someone keeps. The list covers the services
 * that account for nearly all disposable signups; `BLOCKED_SIGNUP_DOMAINS` adds
 * more without a deploy. Sub-domains match too (`x.mailinator.com`).
 */
const DISPOSABLE_DOMAINS = new Set([
  '0-mail.com', '10minutemail.com', '10minutemail.net', '20minutemail.com', '33mail.com',
  'anonbox.net', 'anonymbox.com', 'burnermail.io', 'byom.de', 'cock.li', 'deadaddress.com',
  'discard.email', 'discardmail.com', 'dispostable.com', 'dropmail.me', 'email-fake.com',
  'emailondeck.com', 'emailtemporanea.com', 'fakeinbox.com', 'fakemail.net', 'filzmail.com',
  'getairmail.com', 'getnada.com', 'grr.la', 'guerrillamail.biz', 'guerrillamail.com',
  'guerrillamail.de', 'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org',
  'guerrillamailblock.com', 'harakirimail.com', 'inboxbear.com', 'inboxkitten.com',
  'incognitomail.org', 'jetable.org', 'mail-temp.com', 'mail.tm', 'mailcatch.com',
  'maildrop.cc', 'mailexpire.com', 'mailinator.com', 'mailinator.net', 'mailinator2.com',
  'mailnesia.com', 'mailnull.com', 'mailpoof.com', 'mailsac.com', 'mintemail.com',
  'moakt.com', 'mohmal.com', 'mt2015.com', 'mytemp.email', 'mytrashmail.com', 'nada.email',
  'nowmymail.com', 'owlymail.com', 'pokemail.net', 'sharklasers.com', 'spam4.me',
  'spambog.com', 'spambox.us', 'spamgourmet.com', 'spamex.com', 'spaml.com', 'tempail.com',
  'tempinbox.com', 'tempmail.com', 'tempmail.net', 'tempmail.plus', 'tempmailo.com',
  'temp-mail.io', 'temp-mail.org', 'tempr.email', 'throwawaymail.com', 'tmail.ws',
  'tmpmail.net', 'tmpmail.org', 'trash-mail.com', 'trashmail.com', 'trashmail.de',
  'trashmail.net', 'trbvm.com', 'wegwerfmail.de', 'yopmail.com', 'yopmail.fr', 'yopmail.net',
  'zetmail.com', 'emailnax.com', 'fexbox.org', 'linshiyouxiang.net', 'mailbox.in.ua',
  'tempmailaddress.com', 'mail7.io', 'mailto.plus', 'rover.info', 'chacuo.net',
]);

export function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  return at === -1 ? '' : email.slice(at + 1).trim().toLowerCase();
}

/** True when the address belongs to a disposable provider (or an extra blocked domain). */
export function isDisposableEmail(email: string, extraBlocked: readonly string[] = []): boolean {
  const domain = emailDomain(email);
  if (!domain) return false;
  const blocked = (candidate: string) => DISPOSABLE_DOMAINS.has(candidate) || extraBlocked.includes(candidate);
  if (blocked(domain)) return true;
  // `inbox.mailinator.com` → `mailinator.com`
  const parts = domain.split('.');
  for (let index = 1; index < parts.length - 1; index += 1) {
    if (blocked(parts.slice(index).join('.'))) return true;
  }
  return false;
}
