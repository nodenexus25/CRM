import { createVerify } from 'node:crypto';

/**
 * Amazon SNS → SES bounce and complaint notifications (Phase 5 / Module 6).
 *
 * SNS posts JSON (as `text/plain`) signed with a certificate it hosts. We only
 * act on a message whose signature verifies against a certificate fetched from
 * an `sns.<region>.amazonaws.com` HTTPS URL, from a topic we were configured to
 * trust (`SES_SNS_TOPIC_ARNS`).
 */

export interface SnsMessage {
  Type: 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation';
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: '1' | '2';
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
}

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

/** Only certificates and confirmation links on SNS's own HTTPS hosts are followed. */
export function isSnsUrl(value: string | undefined, pemOnly = false): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && SNS_HOST.test(url.hostname) && (!pemOnly || url.pathname.endsWith('.pem'));
  } catch {
    return false;
  }
}

export function parseSnsMessage(raw: unknown): SnsMessage | null {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const message = value as Partial<SnsMessage>;
  const required = ['Type', 'MessageId', 'TopicArn', 'Message', 'Timestamp', 'SignatureVersion', 'Signature', 'SigningCertURL'] as const;
  if (required.some((key) => typeof message[key] !== 'string')) return null;
  if (!['Notification', 'SubscriptionConfirmation', 'UnsubscribeConfirmation'].includes(message.Type!)) return null;
  return message as SnsMessage;
}

/** The canonical string SNS signs (docs: "Verifying the signatures of Amazon SNS messages"). */
export function stringToSign(message: SnsMessage): string {
  const keys =
    message.Type === 'Notification'
      ? (['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] as const)
      : (['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'] as const);
  return keys
    .filter((key) => message[key] !== undefined)
    .map((key) => `${key}\n${message[key]}\n`)
    .join('');
}

export type CertificateFetcher = (url: string) => Promise<string>;

export async function verifySnsSignature(message: SnsMessage, fetchCertificate: CertificateFetcher): Promise<boolean> {
  if (!isSnsUrl(message.SigningCertURL, true)) return false;
  const algorithm = message.SignatureVersion === '2' ? 'RSA-SHA256' : message.SignatureVersion === '1' ? 'RSA-SHA1' : null;
  if (!algorithm) return false;
  try {
    const certificate = await fetchCertificate(message.SigningCertURL);
    const verifier = createVerify(algorithm);
    verifier.update(stringToSign(message), 'utf8');
    return verifier.verify(certificate, message.Signature, 'base64');
  } catch {
    return false;
  }
}

export interface SesBounce {
  messageId: string;
  email: string;
  type: 'hard' | 'soft' | 'complaint';
  reason?: string;
}

/**
 * The recipients a notification is about. Permanent bounces are hard (the
 * address is suppressed), transient ones soft (recorded only), complaints
 * suppress. Deliveries and anything else are ignored.
 */
export function sesBounces(messageBody: string): SesBounce[] {
  let event: {
    notificationType?: string;
    eventType?: string;
    mail?: { messageId?: string };
    bounce?: { bounceType?: string; bounceSubType?: string; bouncedRecipients?: Array<{ emailAddress?: string; diagnosticCode?: string }> };
    complaint?: { complaintFeedbackType?: string; complainedRecipients?: Array<{ emailAddress?: string }> };
  };
  try {
    event = JSON.parse(messageBody);
  } catch {
    return [];
  }
  const kind = event.notificationType ?? event.eventType;
  const messageId = event.mail?.messageId;
  if (!messageId) return [];
  if (kind === 'Bounce') {
    const type = event.bounce?.bounceType === 'Permanent' ? 'hard' : 'soft';
    return (event.bounce?.bouncedRecipients ?? [])
      .filter((recipient) => recipient.emailAddress)
      .map((recipient) => ({
        messageId,
        email: recipient.emailAddress!.toLowerCase(),
        type,
        reason: (recipient.diagnosticCode ?? `${event.bounce?.bounceType ?? 'Bounce'} / ${event.bounce?.bounceSubType ?? 'General'}`).slice(0, 1000),
      }));
  }
  if (kind === 'Complaint') {
    return (event.complaint?.complainedRecipients ?? [])
      .filter((recipient) => recipient.emailAddress)
      .map((recipient) => ({
        messageId,
        email: recipient.emailAddress!.toLowerCase(),
        type: 'complaint' as const,
        reason: `Spam complaint${event.complaint?.complaintFeedbackType ? ` (${event.complaint.complaintFeedbackType})` : ''}`,
      }));
  }
  return [];
}
