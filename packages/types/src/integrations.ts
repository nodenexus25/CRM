import { z } from 'zod';

/**
 * Mailbox and calendar sync (Phase 6 / Module 5).
 *
 * A user connects their own Google or Microsoft account with OAuth. Then:
 * - **mail**: messages to or from a candidate's address are copied into the
 *   candidate's timeline (everything else is left alone and never stored), and
 *   email sent from TalentFlow can go out through the user's own mailbox, so
 *   replies land in their inbox and the thread stays whole;
 * - **calendar**: interviews the user takes part in are written to their
 *   calendar and kept in step when the interview moves or is cancelled.
 */

export const MAILBOX_PROVIDERS = ['GOOGLE', 'MICROSOFT'] as const;
export type MailboxProvider = (typeof MAILBOX_PROVIDERS)[number];
export const mailboxProviderSchema = z.enum(MAILBOX_PROVIDERS);

export const MAILBOX_PROVIDER_LABELS: Record<MailboxProvider, { name: string; mail: string; calendar: string }> = {
  GOOGLE: { name: 'Google', mail: 'Gmail', calendar: 'Google Calendar' },
  MICROSOFT: { name: 'Microsoft', mail: 'Outlook', calendar: 'Outlook Calendar' },
};

/** `live`: real OAuth app configured; `fake`: test double (never in production); `off`: not available. */
export type IntegrationMode = 'live' | 'fake' | 'off';

export const MAILBOX_STATUSES = ['ACTIVE', 'NEEDS_RECONNECT', 'DISCONNECTED'] as const;
export type MailboxStatus = (typeof MAILBOX_STATUSES)[number];

export interface MailboxProviderAvailability {
  provider: MailboxProvider;
  mode: IntegrationMode;
}

export interface MailboxConnectionView {
  id: string;
  provider: MailboxProvider;
  emailAddress: string;
  status: MailboxStatus;
  mailSyncEnabled: boolean;
  calendarSyncEnabled: boolean;
  /** Email written in TalentFlow is sent through this mailbox instead of the platform's. */
  sendViaMailbox: boolean;
  lastMailSyncAt: string | null;
  lastCalendarSyncAt: string | null;
  lastError: string | null;
  /** Messages copied to candidate timelines so far. */
  messagesLinked: number;
  createdAt: string;
}

export interface IntegrationsOverview {
  providers: MailboxProviderAvailability[];
  connections: MailboxConnectionView[];
}

export interface ConnectMailboxResponse {
  /** Send the browser here to grant access. */
  url: string;
}

export const updateMailboxSchema = z.object({
  mailSyncEnabled: z.boolean().optional(),
  calendarSyncEnabled: z.boolean().optional(),
  sendViaMailbox: z.boolean().optional(),
});
export type UpdateMailboxRequest = z.infer<typeof updateMailboxSchema>;

/** Query parameters the OAuth callback redirects back to the web app with. */
export const INTEGRATION_RESULT_PARAM = 'integration';
