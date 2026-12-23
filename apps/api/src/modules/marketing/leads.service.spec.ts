import type { ConfigService } from '@nestjs/config';
import { demoRequestSchema } from '@talentflow/types';

import { ValidationError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';
import type { PrismaService } from '@/infra/prisma/prisma.service';
import type { EmailQueueService } from '@/infra/queue/email-queue.service';

import { LeadsService } from './leads.service';

function setup(existing: { id: string } | null = null) {
  const create = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cl0000000000leadabc123', ...data }));
  const findFirst = jest.fn(async () => existing);
  const prisma = {
    asSystem: <T>(fn: () => T) => fn(),
    client: { lead: { create, findFirst } },
  } as unknown as PrismaService;
  const enqueue = jest.fn(async (_message: Record<string, unknown>) => undefined);
  const config = {
    get: (key: string) =>
      key === 'onboarding'
        ? { allowDisposableEmail: false, blockedSignupDomains: ['competitor.example'], salesEmail: 'sales@talentflow.test' }
        : { accessSecret: 'x'.repeat(48) },
  } as unknown as ConfigService<AppConfig, true>;
  const service = new LeadsService(prisma, { enqueue } as unknown as EmailQueueService, config);
  return { service, create, findFirst, enqueue };
}

const input = (overrides: Record<string, unknown> = {}) =>
  demoRequestSchema.parse({ name: 'Priya Raman', email: 'Priya@Northstar.example', company: 'Northstar Talent', teamSize: '6-15', ...overrides });

describe('LeadsService.request', () => {
  it('stores the lead, emails sales (reply-to the requester) and confirms to the requester', async () => {
    const { service, create, enqueue } = setup();
    await expect(service.request(input({ phone: '', country: 'in' }), '203.0.113.9')).resolves.toEqual({ received: true });
    const data = create.mock.calls[0]![0].data;
    expect(data).toMatchObject({ email: 'priya@northstar.example', phone: null, country: 'IN', kind: 'DEMO' });
    expect(data.ipHash).toMatch(/^[0-9a-f]{32}$/);
    expect(data.ipHash).not.toContain('203');
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls[0]![0]).toMatchObject({ to: 'sales@talentflow.test', replyTo: 'priya@northstar.example' });
    expect(enqueue.mock.calls[1]![0]).toMatchObject({ to: 'priya@northstar.example', subject: 'Your TalentFlow demo request' });
  });

  it('drops honeypot submissions silently and de-duplicates quick resends', async () => {
    const bot = setup();
    await expect(bot.service.request(input({ website: 'http://spam.example' }), undefined)).resolves.toEqual({ received: true });
    expect(bot.create).not.toHaveBeenCalled();
    expect(bot.enqueue).not.toHaveBeenCalled();

    const again = setup({ id: 'earlier' });
    await again.service.request(input(), undefined);
    expect(again.create).not.toHaveBeenCalled();
    expect(again.enqueue).not.toHaveBeenCalled();
  });

  it('refuses disposable and blocked domains', async () => {
    const { service, create } = setup();
    await expect(service.request(input({ email: 'x@mailinator.com' }), undefined)).rejects.toBeInstanceOf(ValidationError);
    await expect(service.request(input({ email: 'x@competitor.example' }), undefined)).rejects.toBeInstanceOf(ValidationError);
    expect(create).not.toHaveBeenCalled();
  });
});
