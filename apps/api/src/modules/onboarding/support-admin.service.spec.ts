import type { ConfigService } from '@nestjs/config';
import { adminSupportReplySchema } from '@talentflow/types';

import type { AuditService } from '@/common/audit/audit.service';
import { ValidationError } from '@/common/errors/domain-errors';
import { requestContext, type RequestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import type { PrismaService } from '@/infra/prisma/prisma.service';
import type { EmailQueueService } from '@/infra/queue/email-queue.service';

import { SupportAdminService } from './support-admin.service';

function ticketRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ticket-1',
    tenantId: 'tenant-1',
    number: 42,
    category: 'PROBLEM',
    status: 'OPEN',
    subject: 'Import stops at row 500',
    body: 'It stops.',
    details: {},
    contactEmail: 'priya@acme.example',
    createdById: 'user-1',
    resolvedAt: null,
    createdAt: new Date('2026-12-20T10:00:00Z'),
    updatedAt: new Date('2026-12-20T10:00:00Z'),
    lastCustomerMessageAt: new Date('2026-12-20T10:00:00Z'),
    lastStaffMessageAt: null,
    createdBy: { id: 'user-1', firstName: 'Priya', lastName: 'Shah' },
    tenant: { id: 'tenant-1', name: 'Acme Staffing', slug: 'acme' },
    _count: { messages: 0 },
    messages: [
      { id: 'm-note', ticketId: 'ticket-1', tenantId: 'tenant-1', authorType: 'STAFF', authorUserId: 'staff-1', authorName: 'Asha', body: 'Looks like bad data', internal: true, createdAt: new Date() },
    ],
    ...overrides,
  };
}

function setup(row = ticketRow()) {
  const messageCreate = jest.fn((args: { data: Record<string, unknown> }) => args);
  const ticketUpdate = jest.fn((args: { data: Record<string, unknown> }) => args);
  const prisma = {
    asSystem: <T>(fn: () => T) => fn(),
    client: {
      supportTicket: { findUnique: jest.fn(async () => row), update: ticketUpdate },
      supportTicketMessage: { create: messageCreate },
      user: { findUnique: jest.fn(async () => ({ firstName: 'Asha', email: 'asha@talentflow.test' })) },
      $transaction: jest.fn(async (ops: unknown[]) => ops),
    },
  } as unknown as PrismaService;
  const enqueue = jest.fn(async (_message: Record<string, unknown>) => undefined);
  const record = jest.fn(async (_entry: Record<string, unknown>) => undefined);
  const config = {
    get: (key: string) => (key === 'onboarding' ? { supportEmail: 'support@talentflow.test' } : 'https://app.talentflow.test'),
  } as unknown as ConfigService<AppConfig, true>;
  const service = new SupportAdminService(prisma, { enqueue } as unknown as EmailQueueService, { record } as unknown as AuditService, config);
  return { service, messageCreate, ticketUpdate, enqueue, record };
}

describe('SupportAdminService', () => {
  it('emails a staff reply to the requester, names the staff member, and waits on the customer', async () => {
    const { service, messageCreate, ticketUpdate, enqueue, record } = setup();
    await requestContext.run({ requestId: 'r', userId: 'staff-1', bypassTenant: true } as RequestContext, () =>
      service.reply('ticket-1', adminSupportReplySchema.parse({ body: 'Row 501 has a date in the email column.' })),
    );
    expect(messageCreate.mock.calls[0]![0].data).toMatchObject({ authorType: 'STAFF', authorName: 'Asha (TalentFlow support)', internal: false, tenantId: 'tenant-1' });
    expect(ticketUpdate.mock.calls[0]![0].data).toMatchObject({ status: 'WAITING_ON_CUSTOMER', resolvedAt: null });
    expect(ticketUpdate.mock.calls[0]![0].data.lastStaffMessageAt).toBeInstanceOf(Date);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]![0]).toMatchObject({
      to: 'priya@acme.example',
      replyTo: 'support@talentflow.test',
      subject: 'Re: [TF-000042] Import stops at row 500',
      tenantId: 'tenant-1',
      context: { message: 'Row 501 has a date in the email column.', ctaUrl: 'https://app.talentflow.test/support?ticket=ticket-1' },
    });
    expect(record.mock.calls[0]![0]).toMatchObject({ tenantId: 'tenant-1', actorEmail: 'asha@talentflow.test', description: 'Staff replied on TF-000042' });
  });

  it('keeps internal notes off the customer’s inbox and leaves the status alone', async () => {
    const { service, ticketUpdate, enqueue } = setup();
    await service.reply('ticket-1', adminSupportReplySchema.parse({ body: 'Customer is on Starter', internal: true }));
    expect(enqueue).not.toHaveBeenCalled();
    expect(ticketUpdate.mock.calls[0]![0].data).toEqual({});
  });

  it('refuses a reply on a closed ticket but allows a note', async () => {
    const closed = setup(ticketRow({ status: 'CLOSED' }));
    await expect(closed.service.reply('ticket-1', adminSupportReplySchema.parse({ body: 'Hello again' }))).rejects.toBeInstanceOf(ValidationError);
    await expect(closed.service.reply('ticket-1', adminSupportReplySchema.parse({ body: 'For the record', internal: true }))).resolves.toBeDefined();
  });

  it('emails the requester when a ticket is resolved, and not for other status changes', async () => {
    const resolve = setup();
    await resolve.service.update('ticket-1', { status: 'RESOLVED' });
    expect(resolve.ticketUpdate.mock.calls[0]![0].data).toMatchObject({ status: 'RESOLVED' });
    expect(resolve.ticketUpdate.mock.calls[0]![0].data.resolvedAt).toBeInstanceOf(Date);
    expect(resolve.enqueue.mock.calls[0]![0]).toMatchObject({ subject: 'Resolved: [TF-000042] Import stops at row 500' });

    const progress = setup();
    await progress.service.update('ticket-1', { status: 'IN_PROGRESS' });
    expect(progress.enqueue).not.toHaveBeenCalled();
  });

  it('shows staff the internal notes and flags tickets waiting on us', async () => {
    const { service } = setup();
    const detail = await service.get('ticket-1');
    expect(detail.reference).toBe('TF-000042');
    expect(detail.messages).toHaveLength(1);
    expect(detail.messages[0]).toMatchObject({ internal: true });
    expect(detail.awaitingStaff).toBe(true);
  });
});
