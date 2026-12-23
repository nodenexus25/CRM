import type { IntegrationMode, MailboxProvider as ProviderId } from '@talentflow/types';

import type { AppConfig } from '@/config/configuration';

import { FakeMailboxProvider } from './fake.provider';
import { GoogleMailboxProvider } from './google.provider';
import type { MailboxProvider } from './mailbox-provider';
import { MicrosoftMailboxProvider } from './microsoft.provider';

export const MAILBOX_PROVIDERS = Symbol('MAILBOX_PROVIDERS');
export type MailboxProviders = Partial<Record<ProviderId, MailboxProvider>>;

/**
 * A provider is live when its OAuth app is configured, a fake outside
 * production when `INTEGRATIONS_FAKE_ENABLED` is on, and otherwise absent.
 */
export function createMailboxProviders(integrations: AppConfig['integrations']): MailboxProviders {
  const providers: MailboxProviders = {};
  const { GOOGLE, MICROSOFT } = integrations.oauth;
  if (GOOGLE) providers.GOOGLE = new GoogleMailboxProvider(GOOGLE);
  else if (integrations.fakeEnabled) providers.GOOGLE = new FakeMailboxProvider('GOOGLE');
  if (MICROSOFT) providers.MICROSOFT = new MicrosoftMailboxProvider(MICROSOFT);
  else if (integrations.fakeEnabled) providers.MICROSOFT = new FakeMailboxProvider('MICROSOFT');
  return providers;
}

export function providerMode(providers: MailboxProviders, id: ProviderId): IntegrationMode {
  return providers[id]?.mode ?? 'off';
}
