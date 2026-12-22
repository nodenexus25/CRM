import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { resolvePeriod } from '@talentflow/types';

import { EmailQueueService } from '@/infra/queue/email-queue.service';
import { QUEUE_NAMES, type TaskReminderJob } from '@/infra/queue/queue.constants';
import { TaskRemindersService } from '@/modules/tasks/task-reminders.service';

import { createTenantScenario, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Task reminders & the user's calendar (Phase 4, Module 0 #1, #3, #4).
 *
 * The real `task-reminder` worker runs in-process, so the first case proves the
 * end-to-end path (delayed job → claim → notification). The rest drive the
 * service directly to pin the invariants that make delivery safe: claim-once,
 * stale epochs, cancellation on complete/delete, and the reconciliation sweep.
 */

const MINUTE_MS = 60_000;

interface TaskShape {
  id: string;
  reminderAt: string | null;
}

interface NotificationShape {
  type: string;
  title: string;
  link: string | null;
}

describe('Task reminders (e2e)', () => {
  let testApp: TestApp;
  let http: TestHttpClient;
  let scenario: TenantScenario;
  let reminders: TaskRemindersService;
  let queue: Queue<TaskReminderJob>;
  let enqueueEmail: jest.SpyInstance;

  beforeAll(async () => {
    testApp = await createTestApp();
    reminders = testApp.app.get(TaskRemindersService);
    queue = testApp.app.get(getQueueToken(QUEUE_NAMES.taskReminder));
  });

  beforeEach(async () => {
    await resetDatabase();
    scenario = await createTenantScenario();
    http = new TestHttpClient(testApp.server, testApp.prefix);
    await http.login(scenario.admin.email, TEST_PASSWORD);
    enqueueEmail = jest.spyOn(testApp.app.get(EmailQueueService), 'enqueue').mockResolvedValue();
  });

  afterEach(() => {
    enqueueEmail.mockRestore();
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  async function createTask(body: Record<string, unknown>): Promise<TaskShape> {
    const response = await http.post('/tasks', { body });
    expect(response.status).toBe(201);
    return response.body.data as TaskShape;
  }

  async function reminderNotifications(): Promise<NotificationShape[]> {
    const response = await http.get('/notifications?type=task.reminder');
    expect(response.status).toBe(200);
    return (response.body.data as { items: NotificationShape[] }).items;
  }

  async function sentAt(taskId: string): Promise<Date | null> {
    const row = await getSystemPrisma().task.findUniqueOrThrow({
      where: { id: taskId },
      select: { reminderSentAt: true },
    });
    return row.reminderSentAt;
  }

  async function waitFor<T>(probe: () => Promise<T | null | undefined | false>, timeoutMs = 15_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await probe();
      if (value) return value;
      if (Date.now() > deadline) throw new Error('Timed out waiting for the reminder worker');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  it('delivers a due reminder through the queue, in-app and by email, exactly once', async () => {
    const task = await createTask({
      title: 'Call back Priya',
      reminderAt: new Date(Date.now() + 1_000).toISOString(),
      dueAt: new Date(Date.now() + 60 * MINUTE_MS).toISOString(),
    });

    const [notification] = await waitFor(async () => {
      const items = await reminderNotifications();
      return items.length > 0 ? items : null;
    });
    expect(notification?.title).toBe('Reminder: Call back Priya');
    expect(notification?.link).toBe(`/tasks?taskId=${task.id}`);
    expect(await sentAt(task.id)).not.toBeNull();

    // Defaults route task reminders to email too, rendered in the user's zone.
    expect(enqueueEmail).toHaveBeenCalledTimes(1);
    expect(enqueueEmail.mock.calls[0]?.[0]).toMatchObject({
      to: scenario.admin.email,
      template: 'task-reminder',
    });
    expect(String(enqueueEmail.mock.calls[0]?.[0].context.due)).toMatch(/^Due \w{3}, \d+ \w{3} \d{4}, .+ UTC$/);

    // A duplicate job or a sweep racing the job claims nothing.
    const reminderAt = new Date(task.reminderAt as string);
    expect(await reminders.deliver(scenario.tenant.id, task.id, reminderAt)).toBe('already_sent');
    await reminders.sweep();
    expect(await reminderNotifications()).toHaveLength(1);
    expect(enqueueEmail).toHaveBeenCalledTimes(1);
  });

  it('honours notification preferences', async () => {
    const off = await http.patch('/users/me', {
      body: { notificationPreferences: { task_reminder: { inApp: false } } },
    });
    expect(off.status).toBe(200);

    // The merge keeps the untouched channel and the other events at their values.
    const me = await http.get('/auth/session');
    const prefs = (me.body.data as { user: { notificationPreferences: Record<string, unknown> } }).user
      .notificationPreferences;
    expect(prefs.task_reminder).toEqual({ inApp: false, email: true });
    expect(prefs.task_assigned).toEqual({ inApp: true, email: false });

    const task = await createTask({ title: 'Quiet', reminderAt: new Date(Date.now() + 60 * MINUTE_MS).toISOString() });
    expect(await reminders.deliver(scenario.tenant.id, task.id, new Date(task.reminderAt as string))).toBe('sent');
    expect(await reminderNotifications()).toHaveLength(0);
    expect(enqueueEmail).toHaveBeenCalledTimes(1);
  });

  it('reschedules a moved reminder and treats the old epoch as stale', async () => {
    const first = new Date(Date.now() + 60 * MINUTE_MS);
    const second = new Date(Date.now() + 120 * MINUTE_MS);
    const task = await createTask({ title: 'Move me', reminderAt: first.toISOString() });
    expect(await queue.getJob(TaskRemindersService.jobId(task.id, first))).toBeDefined();

    // Pretend the first one went out, then move it: the marker re-arms.
    await getSystemPrisma().task.update({ where: { id: task.id }, data: { reminderSentAt: new Date() } });
    const moved = await http.patch(`/tasks/${task.id}`, { body: { reminderAt: second.toISOString() } });
    expect(moved.status).toBe(200);
    expect(await sentAt(task.id)).toBeNull();

    expect(await queue.getJob(TaskRemindersService.jobId(task.id, first))).toBeUndefined();
    expect(await queue.getJob(TaskRemindersService.jobId(task.id, second))).toBeDefined();

    // A job for the old time that slipped through removal sends nothing.
    expect(await reminders.deliver(scenario.tenant.id, task.id, first)).toBe('stale');

    // An unrelated edit leaves the schedule alone.
    await http.patch(`/tasks/${task.id}`, { body: { title: 'Renamed' } });
    expect(await queue.getJob(TaskRemindersService.jobId(task.id, second))).toBeDefined();
  });

  it('cancels the reminder when the task is completed or deleted', async () => {
    const at = new Date(Date.now() + 60 * MINUTE_MS);
    const done = await createTask({ title: 'Done soon', reminderAt: at.toISOString() });
    const gone = await createTask({ title: 'Gone soon', reminderAt: at.toISOString() });

    expect((await http.post(`/tasks/${done.id}/complete`)).status).toBe(201);
    expect((await http.delete(`/tasks/${gone.id}`)).status).toBe(200);

    expect(await queue.getJob(TaskRemindersService.jobId(done.id, at))).toBeUndefined();
    expect(await queue.getJob(TaskRemindersService.jobId(gone.id, at))).toBeUndefined();
    expect(await reminders.deliver(scenario.tenant.id, done.id, at)).toBe('stale');
    expect(await reminders.deliver(scenario.tenant.id, gone.id, at)).toBe('stale');
  });

  it('sweeps up reminders the queue never delivered, within 24 hours, per tenant', async () => {
    const other = await createTenantScenario();
    const system = getSystemPrisma();
    const missed = (tenantId: string, assigneeId: string, ageMs: number, title: string) =>
      system.task.create({
        data: {
          tenantId,
          title,
          status: 'OPEN',
          priority: 'MEDIUM',
          assigneeId,
          createdById: assigneeId,
          reminderAt: new Date(Date.now() - ageMs),
        },
      });

    const recent = await missed(scenario.tenant.id, scenario.admin.id, 10 * MINUTE_MS, 'Missed');
    const elsewhere = await missed(other.tenant.id, other.admin.id, 10 * MINUTE_MS, 'Missed elsewhere');
    const ancient = await missed(scenario.tenant.id, scenario.admin.id, 30 * 60 * MINUTE_MS, 'Ancient');

    expect(await reminders.sweep()).toBe(2);
    expect(await sentAt(recent.id)).not.toBeNull();
    expect(await sentAt(elsewhere.id)).not.toBeNull();
    expect(await sentAt(ancient.id)).toBeNull();

    const notifications = await system.notification.findMany({
      where: { type: 'task.reminder' },
      select: { tenantId: true, userId: true },
    });
    expect(notifications).toEqual(
      expect.arrayContaining([
        { tenantId: scenario.tenant.id, userId: scenario.admin.id },
        { tenantId: other.tenant.id, userId: other.admin.id },
      ]),
    );
    expect(notifications).toHaveLength(2);
    expect(await reminders.sweep()).toBe(0);
  });

  it('builds My Day in the caller’s own timezone', async () => {
    const zone = 'Pacific/Kiritimati'; // UTC+14: "today" differs from UTC for most of the day
    expect((await http.patch('/users/me', { body: { timezone: 'Mars/Olympus' } })).status).toBe(422);
    expect((await http.patch('/users/me', { body: { timezone: zone } })).status).toBe(200);

    const today = resolvePeriod('today', { timezone: zone });
    const week = resolvePeriod('this_week', { timezone: zone, weekStartsOn: 1 });
    const dueToday = await createTask({ title: 'Kiritimati today', dueAt: new Date(today.start.getTime() + MINUTE_MS).toISOString() });
    const laterThisWeek =
      week.end.getTime() > today.end.getTime()
        ? await createTask({ title: 'Later', dueAt: new Date(week.end.getTime() - MINUTE_MS).toISOString() })
        : null;

    const response = await http.get('/tasks/my-day');
    expect(response.status).toBe(200);
    const day = response.body.data as { date: string; timezone: string; tasks: TaskShape[]; dueLaterThisWeek: TaskShape[] };

    expect(day.timezone).toBe(zone);
    expect(day.date).toBe(today.start.toISOString());
    expect(day.tasks.map((task) => task.id)).toEqual([dueToday.id]);
    expect(day.dueLaterThisWeek.map((task) => task.id)).toEqual(laterThisWeek ? [laterThisWeek.id] : []);
  });

  it('invites new users on the workspace clock', async () => {
    await getSystemPrisma().tenant.update({
      where: { id: scenario.tenant.id },
      data: { settings: { legalName: 'X', timezone: 'Asia/Kolkata', currency: 'INR', dateFormat: 'DD/MM/YYYY' } },
    });
    const invited = await http.post('/users/invite', {
      body: {
        email: `invitee-${Date.now()}@example.test`,
        firstName: 'New',
        lastName: 'Person',
        roleIds: [scenario.roles.get('RECRUITER') as string],
        sendInvite: false,
      },
    });
    expect(invited.status).toBe(201);
    const row = await getSystemPrisma().user.findUniqueOrThrow({
      where: { id: (invited.body.data as { id: string }).id },
      select: { timezone: true },
    });
    expect(row.timezone).toBe('Asia/Kolkata');
  });

  // ---------------------------------------------------------------------------
  // "Task assigned" notifications
  // ---------------------------------------------------------------------------

  describe('task assigned', () => {
    async function assignedNotifications(userId: string) {
      return getSystemPrisma().notification.findMany({
        where: { tenantId: scenario.tenant.id, userId, type: 'task.assigned' },
        orderBy: { createdAt: 'asc' },
      });
    }

    function assignedEmails() {
      return enqueueEmail.mock.calls.filter(
        ([job]) => (job as { template?: string }).template === 'task-assigned',
      );
    }

    it('notifies the assignee in-app when a task is created for someone else (email off by default)', async () => {
      const dueAt = new Date(Date.now() + 2 * 24 * 60 * MINUTE_MS);
      const task = await createTask({
        title: 'Call the hiring manager',
        assigneeId: scenario.recruiter.id,
        dueAt: dueAt.toISOString(),
      });

      const notes = await assignedNotifications(scenario.recruiter.id);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({
        channel: 'IN_APP',
        title: `${scenario.admin.firstName} ${scenario.admin.lastName} assigned you: Call the hiring manager`.replace(
          /\s+/g,
          ' ',
        ),
        link: `/tasks?taskId=${task.id}`,
      });
      expect(notes[0]?.body).toMatch(/^Due /);
      expect(assignedEmails()).toHaveLength(0);
    });

    it('emails as well when the assignee turned email on, and sends nothing when both channels are off', async () => {
      const prisma = getSystemPrisma();
      await prisma.user.update({
        where: { id: scenario.recruiter.id },
        data: { notificationPreferences: { task_assigned: { inApp: true, email: true } } },
      });
      await createTask({ title: 'Send the shortlist', assigneeId: scenario.recruiter.id });

      const emails = assignedEmails();
      expect(emails).toHaveLength(1);
      expect(emails[0]?.[0]).toMatchObject({
        to: scenario.recruiter.email,
        subject: 'New task: Send the shortlist',
        template: 'task-assigned',
        tenantId: scenario.tenant.id,
      });

      await prisma.user.update({
        where: { id: scenario.recruiter.id },
        data: { notificationPreferences: { task_assigned: { inApp: false, email: false } } },
      });
      await createTask({ title: 'Muted', assigneeId: scenario.recruiter.id });
      expect(await assignedNotifications(scenario.recruiter.id)).toHaveLength(1);
      expect(assignedEmails()).toHaveLength(1);
    });

    it('does not notify when you assign a task to yourself', async () => {
      await createTask({ title: 'Implicitly mine' });
      await createTask({ title: 'Explicitly mine', assigneeId: scenario.admin.id });
      await createTask({ title: 'Nobody', assigneeId: null });

      expect(await assignedNotifications(scenario.admin.id)).toHaveLength(0);
      expect(
        await getSystemPrisma().notification.count({ where: { tenantId: scenario.tenant.id, type: 'task.assigned' } }),
      ).toBe(0);
    });

    it('notifies on reassignment to someone else, not on other edits or on reassigning to yourself', async () => {
      const task = await createTask({ title: 'Prep the interview pack' });
      expect(await assignedNotifications(scenario.recruiter.id)).toHaveLength(0);

      const moved = await http.patch(`/tasks/${task.id}`, { body: { assigneeId: scenario.recruiter.id } });
      expect(moved.status).toBe(200);
      expect(await assignedNotifications(scenario.recruiter.id)).toHaveLength(1);

      // Same assignee again, or an unrelated edit: no repeat.
      expect((await http.patch(`/tasks/${task.id}`, { body: { assigneeId: scenario.recruiter.id } })).status).toBe(200);
      expect((await http.patch(`/tasks/${task.id}`, { body: { title: 'Prep the pack' } })).status).toBe(200);
      expect(await assignedNotifications(scenario.recruiter.id)).toHaveLength(1);

      // Taking it back yourself is not news to you.
      expect((await http.patch(`/tasks/${task.id}`, { body: { assigneeId: scenario.admin.id } })).status).toBe(200);
      expect(await assignedNotifications(scenario.admin.id)).toHaveLength(0);
    });
  });
});
