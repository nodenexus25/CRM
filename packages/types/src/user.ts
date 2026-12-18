import { z } from 'zod';

import {
  emailSchema,
  idSchema,
  nameSchema,
  paginationQuerySchema,
  phoneSchema,
  urlSchema,
} from './common';
import { roleKeySchema, userStatusSchema } from './enums';
import { ianaTimezoneSchema } from './time';

// ---------------------------------------------------------------------------
// Assignment
// ---------------------------------------------------------------------------

export const assignRolesSchema = z.object({
  roleIds: z.array(idSchema).min(1, 'Select at least one role').max(10),
});
export type AssignRolesRequest = z.infer<typeof assignRolesSchema>;

export const assignTeamsSchema = z.object({
  teamIds: z.array(idSchema).max(20),
});
export type AssignTeamsRequest = z.infer<typeof assignTeamsSchema>;

// ---------------------------------------------------------------------------
// Invite / create
// ---------------------------------------------------------------------------

export const inviteUserSchema = z.object({
  email: emailSchema,
  firstName: nameSchema,
  lastName: nameSchema,
  title: z.string().trim().max(80).optional(),
  phone: phoneSchema.optional().or(z.literal('')),
  roleIds: z.array(idSchema).min(1, 'Select at least one role').max(10),
  teamIds: z.array(idSchema).max(20).default([]),
  /** Send the invitation email now (default) or create the user silently. */
  sendInvite: z.boolean().default(true),
});
export type InviteUserRequest = z.infer<typeof inviteUserSchema>;

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

export const updateUserSchema = z.object({
  firstName: nameSchema.optional(),
  lastName: nameSchema.optional(),
  title: z.string().trim().max(80).nullable().optional(),
  phone: phoneSchema.nullable().optional().or(z.literal('')),
  avatarUrl: urlSchema.nullable().optional(),
  timezone: ianaTimezoneSchema.optional(),
  locale: z.string().trim().max(10).optional(),
  status: userStatusSchema.optional(),
  roleIds: z.array(idSchema).max(10).optional(),
  teamIds: z.array(idSchema).max(20).optional(),
});
export type UpdateUserRequest = z.infer<typeof updateUserSchema>;

// ---------------------------------------------------------------------------
// Notification preferences
// ---------------------------------------------------------------------------

/** Events a user can route to in-app and/or email delivery. */
export const NOTIFICATION_EVENTS = [
  'task_reminder',
  'task_assigned',
  'goal_at_risk',
  'goal_summary',
  'report_delivery',
  'export_ready',
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export const NOTIFICATION_EVENT_LABELS: Record<NotificationEvent, { label: string; description: string }> = {
  task_reminder: { label: 'Task reminders', description: 'When a reminder you set on a task comes due.' },
  task_assigned: { label: 'Task assignments', description: 'When someone assigns a task to you.' },
  goal_at_risk: { label: 'Goals at risk', description: 'Mid-period warning when a goal is behind pace.' },
  goal_summary: { label: 'Goal summaries', description: 'How you finished against each goal at period end.' },
  report_delivery: { label: 'Scheduled reports', description: 'A copy of scheduled reports you are subscribed to.' },
  export_ready: { label: 'Exports ready', description: 'When a large export finishes and is ready to download.' },
};

// A type alias (not an interface) so the value stays assignable to Prisma JSON.
export type ChannelPreference = {
  inApp: boolean;
  email: boolean;
};

/** Defaults: everything in-app; email for reminders, at-risk goals and scheduled reports. */
export const DEFAULT_NOTIFICATION_PREFERENCES: Record<NotificationEvent, ChannelPreference> = {
  task_reminder: { inApp: true, email: true },
  task_assigned: { inApp: true, email: false },
  goal_at_risk: { inApp: true, email: true },
  goal_summary: { inApp: true, email: false },
  report_delivery: { inApp: true, email: true },
  export_ready: { inApp: true, email: false },
};

/** A partial override for one event: omitted channels keep their current value. */
const channelOverrideSchema = z
  .object({ inApp: z.boolean().optional(), email: z.boolean().optional() })
  .strip()
  .optional();

export const notificationPreferencesSchema = z
  .object({
    task_reminder: channelOverrideSchema,
    task_assigned: channelOverrideSchema,
    goal_at_risk: channelOverrideSchema,
    goal_summary: channelOverrideSchema,
    report_delivery: channelOverrideSchema,
    export_ready: channelOverrideSchema,
  } satisfies Record<NotificationEvent, typeof channelOverrideSchema>)
  .strip();
export type NotificationPreferencesInput = z.infer<typeof notificationPreferencesSchema>;
export type NotificationPreferences = Record<NotificationEvent, ChannelPreference>;

/** Merges stored (possibly partial or legacy) JSON over the defaults. */
export function resolveNotificationPreferences(stored: unknown): NotificationPreferences {
  const parsed = notificationPreferencesSchema.safeParse(stored ?? {});
  const value = parsed.success ? parsed.data : {};
  const result = {} as NotificationPreferences;
  for (const event of NOTIFICATION_EVENTS) {
    result[event] = { ...DEFAULT_NOTIFICATION_PREFERENCES[event], ...(value[event] ?? {}) };
  }
  return result;
}

export const updateProfileSchema = updateUserSchema.pick({
  firstName: true,
  lastName: true,
  title: true,
  phone: true,
  avatarUrl: true,
  timezone: true,
  locale: true,
}).extend({
  notificationPreferences: notificationPreferencesSchema.optional(),
});
export type UpdateProfileRequest = z.infer<typeof updateProfileSchema>;

export const adminResetPasswordSchema = z.object({
  newPassword: z
    .string()
    .min(10)
    .max(128)
    .regex(/[a-z]/)
    .regex(/[A-Z]/)
    .regex(/\d/),
  /** Force the user to change it at next sign-in. */
  requireChange: z.boolean().default(true),
});
export type AdminResetPasswordRequest = z.infer<typeof adminResetPasswordSchema>;

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export const userQuerySchema = paginationQuerySchema.extend({
  status: userStatusSchema.optional(),
  roleKey: roleKeySchema.optional(),
  teamId: idSchema.optional(),
  sortBy: z
    .enum(['createdAt', 'firstName', 'lastName', 'email', 'lastLoginAt', 'status'])
    .default('createdAt'),
});
export type UserQuery = z.infer<typeof userQuerySchema>;

export interface UserListItem {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  title: string | null;
  avatarUrl: string | null;
  phone: string | null;
  status: z.infer<typeof userStatusSchema>;
  emailVerified: boolean;
  timezone: string;
  locale: string;
  roles: { id: string; key: z.infer<typeof roleKeySchema>; name: string }[];
  teams: { id: string; name: string }[];
  lastLoginAt: string | null;
  createdAt: string;
  /** Open work, surfaced on the team page. */
  openJobs: number;
  openTasks: number;
}

export interface UserDetail extends UserListItem {
  permissions: string[];
  activeSessions: { id: string; userAgent: string | null; ip: string | null; createdAt: string; expiresAt: string }[];
  recentActivity: {
    id: string;
    action: string;
    entity: string;
    entityId: string | null;
    createdAt: string;
  }[];
}

/** Backwards-compatible alias used by the auth module. */
export const sessionUserQuerySchema = z.object({
  relationship: z.enum(['jobs', 'candidates', 'clients']).optional(),
});
export type SessionUserQuery = z.infer<typeof sessionUserQuerySchema>;

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

export const createTeamSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(400).optional(),
  color: z
    .string()
    .trim()
    .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/)
    .optional(),
  parentId: idSchema.nullable().optional(),
  leaderId: idSchema.nullable().optional(),
  memberIds: z.array(idSchema).max(200).default([]),
});
export type CreateTeamRequest = z.infer<typeof createTeamSchema>;

export const updateTeamSchema = createTeamSchema.partial();
export type UpdateTeamRequest = z.infer<typeof updateTeamSchema>;

export interface TeamListItem {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  parentId: string | null;
  leader: { id: string; fullName: string; avatarUrl: string | null } | null;
  memberCount: number;
  openJobs: number;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export const notificationQuerySchema = paginationQuerySchema.extend({
  unreadOnly: z.coerce.boolean().default(false),
  type: z.string().trim().max(48).optional(),
});
export type NotificationQuery = z.infer<typeof notificationQuerySchema>;

export const markNotificationsSchema = z.object({
  ids: z.array(idSchema).min(1).max(200),
  read: z.boolean().default(true),
});
export type MarkNotificationsRequest = z.infer<typeof markNotificationsSchema>;

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read: boolean;
  actor: { id: string; fullName: string; avatarUrl: string | null } | null;
  createdAt: string;
}

export interface NotificationSummary {
  unread: number;
  items: NotificationItem[];
}

