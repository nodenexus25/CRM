import type { EmailBrand } from './email-renderer';
import type { MailTemplate } from './mailer.service';

/**
 * One realistic context per template: the console's email previews
 * (`/admin/emails`) render these, and `email-renderer.spec.ts` renders every
 * one to prove nothing is left unfilled. When a template gains a variable,
 * add it here.
 */
export interface EmailSample {
  template: MailTemplate;
  /** What triggers it, for the console list. */
  description: string;
  subject: string;
  /** Workspace-branded (invites, tasks, goals, reports, exports) or TalentFlow-branded. */
  workspaceBranded: boolean;
  context: Record<string, unknown>;
}

const app = 'https://app.talentflow.app';

export const SAMPLE_WORKSPACE_BRAND: EmailBrand = {
  name: 'Acme Staffing',
  logoUrl: null,
  color: '#0E7490',
  isWorkspace: true,
};

export const EMAIL_SAMPLES: readonly EmailSample[] = [
  {
    template: 'portal-link',
    description: 'Candidate or client portal link (sent by a recruiter or asked for on the careers page)',
    subject: 'Your link to the Acme Staffing portal',
    workspaceBranded: true,
    context: {
      firstName: 'Priya',
      heading: 'Your Acme Staffing candidate portal',
      intro: 'here is your personal link to follow your applications, see your interviews and keep your details up to date.',
      reason: 'Acme Staffing sent you a portal link',
      portalUrl: `${app}/portal#token=sample`,
      expiresOn: '22 January 2027',
    },
  },
  {
    template: 'verify-email',
    description: 'Sign-up: confirm the email address',
    subject: 'Confirm your email address',
    workspaceBranded: false,
    context: { firstName: 'Priya', tenantName: 'Acme Staffing', verifyUrl: `${app}/verify-email?token=sample`, expiresInHours: 24 },
  },
  {
    template: 'welcome',
    description: 'Sign-up: the workspace is ready',
    subject: 'Welcome to TalentFlow',
    workspaceBranded: false,
    context: { firstName: 'Priya', tenantName: 'Acme Staffing', planName: 'Growth', trialEndsAt: '7 January 2027' },
  },
  {
    template: 'invite',
    description: 'A member is invited to a workspace',
    subject: 'Priya Shah invited you to Acme Staffing',
    workspaceBranded: true,
    context: {
      inviterName: 'Priya Shah',
      tenantName: 'Acme Staffing',
      roleName: 'Recruiter',
      inviteUrl: `${app}/accept-invite?token=sample`,
      expiresInDays: 7,
    },
  },
  {
    template: 'reset-password',
    description: 'Forgot password',
    subject: 'Reset your password',
    workspaceBranded: false,
    context: { firstName: 'Priya', resetUrl: `${app}/reset-password?token=sample`, expiresInMinutes: 30 },
  },
  {
    template: 'password-changed',
    description: 'Password changed (security notice)',
    subject: 'Your password was changed',
    workspaceBranded: false,
    context: { firstName: 'Priya' },
  },
  {
    template: 'security-alert',
    description: '2FA turned on or off, recovery codes renewed, new sign-in (security notice)',
    subject: 'Two-factor sign-in was turned off',
    workspaceBranded: false,
    context: {
      firstName: 'Priya',
      heading: 'Two-factor sign-in was turned off',
      body: 'two-factor sign-in was just turned off for your account. Signing in now needs only your password.',
      rows: [
        { label: 'When', value: '24 Dec 2026, 10:42 IST' },
        { label: 'Browser', value: 'Chrome on Windows' },
        { label: 'IP address', value: '203.0.113.24' },
      ],
      securityUrl: `${app}/settings/security`,
    },
  },
  {
    template: 'task-assigned',
    description: 'A task is assigned to someone else',
    subject: 'New task: Call back Rahul about the Pune role',
    workspaceBranded: true,
    context: { firstName: 'Sam', taskTitle: 'Call back Rahul about the Pune role', actorName: 'Priya Shah', due: 'Due today, 4:00 pm', taskUrl: `${app}/tasks?task=sample` },
  },
  {
    template: 'task-reminder',
    description: 'A task reminder fires',
    subject: 'Reminder: Send shortlist to Globex',
    workspaceBranded: true,
    context: { firstName: 'Sam', taskTitle: 'Send shortlist to Globex', remindedAt: '24 Dec, 10:00 am', due: 'Due today, 12:00 pm', taskUrl: `${app}/tasks?task=sample` },
  },
  {
    template: 'goal-update',
    description: 'A goal is at risk, or its period ended',
    subject: 'Goal at risk: 8 placements this quarter',
    workspaceBranded: true,
    context: {
      firstName: 'Sam',
      heading: 'Your placements goal is behind pace',
      body: 'you have 3 of 8 placements with 40 days left. At this pace you would finish with 5.',
      goalsUrl: `${app}/goals`,
      preferenceLabel: 'goal alerts',
    },
  },
  {
    template: 'report-delivery',
    description: 'A scheduled report is emailed',
    subject: 'Weekly placements — last week',
    workspaceBranded: true,
    context: {
      firstName: 'Sam',
      reportName: 'Weekly placements',
      workspace: 'Acme Staffing',
      rangeLabel: 'Last week',
      formatLabel: 'PDF',
      summary: '6 placements, ₹14.2 lakh in fees, up 20 % on the week before.',
      downloadUrl: null,
      reportUrl: `${app}/reports/placements_by_recruiter`,
      scheduledBy: 'Priya Shah',
      external: false,
    },
  },
  {
    template: 'export-ready',
    description: 'A background export finished',
    subject: 'Your export is ready',
    workspaceBranded: true,
    context: { firstName: 'Sam', exportName: 'Candidates — Pune Java', rows: '12,480', formatLabel: 'Excel', expiresAt: '31 Dec 2026', downloadUrl: `${app}/reports/exports` },
  },
  {
    template: 'billing-notice',
    description: 'Trial reminders, payments, dunning, plan changes',
    subject: 'Your trial ends in 3 days',
    workspaceBranded: false,
    context: {
      firstName: 'Priya',
      heading: 'Your trial ends in 3 days',
      body: 'the Acme Staffing trial ends on 7 January. Choose a plan to keep everything as it is; after that the workspace becomes read-only until you do.',
      ctaUrl: `${app}/settings/billing`,
      ctaLabel: 'Choose a plan',
      workspaceName: 'Acme Staffing',
    },
  },
  {
    template: 'account-notice',
    description: 'Workspace deletion scheduled or cancelled (security notice)',
    subject: 'Acme Staffing is scheduled for deletion',
    workspaceBranded: false,
    context: {
      firstName: 'Priya',
      heading: 'Acme Staffing is scheduled for deletion',
      body: 'an admin scheduled this workspace for permanent deletion on 31 December. Any admin can cancel until then.',
      ctaUrl: `${app}/settings/data`,
      ctaLabel: 'Review or cancel',
      workspaceName: 'Acme Staffing',
    },
  },
  {
    template: 'support-ticket',
    description: 'Support: request received, staff reply, resolved',
    subject: 'Re: [TF-000123] Import stops at row 500',
    workspaceBranded: false,
    context: {
      reference: 'TF-000123',
      heading: 'Asha from the TalentFlow team replied',
      intro: 'About your request “Import stops at row 500”. Status: Waiting on you.',
      rows: [],
      message: 'Thanks for the file. Row 501 has a date in the email column; fix it and the rest imports. Could you confirm?',
      ctaUrl: `${app}/support?ticket=sample`,
      ctaLabel: 'View the conversation',
    },
  },
];

export function emailSample(template: string): EmailSample | undefined {
  return EMAIL_SAMPLES.find((sample) => sample.template === template);
}
