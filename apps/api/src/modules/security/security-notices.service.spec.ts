import type { ConfigService } from '@nestjs/config';

import type { AppConfig } from '@/config/configuration';
import type { PrismaService } from '@/infra/prisma/prisma.service';
import type { EmailQueueService } from '@/infra/queue/email-queue.service';

import { SecurityNoticesService } from './security-notices.service';

const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CHROME_WIN_NEWER = CHROME_WIN.replace('131.0.0.0', '132.0.0.0');
const SAFARI_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

function setup(previous: (string | null)[]) {
  const enqueue = jest.fn(async (_message: Record<string, unknown>) => undefined);
  const prisma = {
    client: {
      refreshToken: { findMany: jest.fn(async () => previous.map((userAgent) => ({ userAgent }))) },
      user: {
        findFirst: jest.fn(async () => ({ email: 'sam@acme.example', firstName: 'Sam', tenantId: 'tenant-1', tenant: { name: 'Acme Staffing', settings: { timezone: 'Asia/Kolkata' } } })),
      },
    },
  } as unknown as PrismaService;
  const config = { get: () => 'https://app.talentflow.test' } as unknown as ConfigService<AppConfig, true>;
  return { service: new SecurityNoticesService(prisma, { enqueue } as unknown as EmailQueueService, config), enqueue };
}

describe('SecurityNoticesService', () => {
  it('treats the first sign-in ever as expected, not as a new device', async () => {
    await expect(setup([]).service.isNewDevice('u', CHROME_WIN)).resolves.toBe(false);
  });

  it('ignores a browser update but flags a different browser and OS', async () => {
    const { service } = setup([CHROME_WIN]);
    await expect(service.isNewDevice('u', CHROME_WIN_NEWER)).resolves.toBe(false);
    await expect(service.isNewDevice('u', SAFARI_IOS)).resolves.toBe(true);
  });

  it('sends a TalentFlow-branded security alert with the browser, IP and workspace', async () => {
    const { service, enqueue } = setup([]);
    await service.notify('u', 'new_sign_in', { ip: '203.0.113.24', userAgent: SAFARI_IOS });
    const message = enqueue.mock.calls[0]![0] as { to: string; template: string; subject: string; context: { rows: { label: string; value: string }[]; securityUrl: string } };
    expect(message).toMatchObject({ to: 'sam@acme.example', template: 'security-alert', subject: 'New sign-in to your account' });
    expect(message.context.rows).toEqual(
      expect.arrayContaining([
        { label: 'Workspace', value: 'Acme Staffing' },
        { label: 'Browser', value: 'Safari on iOS' },
        { label: 'IP address', value: '203.0.113.24' },
      ]),
    );
    expect(message.context.securityUrl).toBe('https://app.talentflow.test/settings/security');
  });

  it('never throws: a failed enqueue is only logged', async () => {
    const { service, enqueue } = setup([]);
    enqueue.mockRejectedValueOnce(new Error('redis down'));
    await expect(service.notify('u', 'two_factor_off')).resolves.toBeUndefined();
  });
});
