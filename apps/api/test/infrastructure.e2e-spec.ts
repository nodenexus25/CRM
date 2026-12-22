import { createSign, generateKeyPairSync } from 'node:crypto';

import supertest from 'supertest';

import { stringToSign, type SnsMessage } from '@/modules/email/ses-notifications';
import { SesWebhookController } from '@/modules/email/ses-webhook.controller';

import { createTenantScenario, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { apiPath, createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Phase 5 / Module 6: production plumbing that runs inside the API.
 *
 * The SES → SNS bounce feed arrives as signed `text/plain` JSON from AWS. These
 * specs post exactly that (with a locally generated signing key standing in for
 * SNS's certificate) and check that a bounce lands only in the workspace that
 * sent the message.
 */

const TOPIC = process.env.SES_SNS_TOPIC_ARNS ?? '';
const CERT_URL = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-e2e.pem';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();

function signed(fields: Partial<SnsMessage>): SnsMessage {
  const message = {
    Type: 'Notification',
    MessageId: `sns-${Math.random().toString(36).slice(2)}`,
    TopicArn: TOPIC,
    Message: '{}',
    Timestamp: new Date().toISOString(),
    SignatureVersion: '2',
    SigningCertURL: CERT_URL,
    Signature: '',
    ...fields,
  } as SnsMessage;
  const signer = createSign('RSA-SHA256');
  signer.update(stringToSign(message));
  return { ...message, Signature: signer.sign(privateKey, 'base64') };
}

function bounceFor(sesMessageId: string, email: string, bounceType: 'Permanent' | 'Transient' = 'Permanent'): string {
  return JSON.stringify({
    notificationType: 'Bounce',
    mail: { messageId: sesMessageId },
    bounce: { bounceType, bounceSubType: 'General', bouncedRecipients: [{ emailAddress: email, diagnosticCode: 'smtp; 550 5.1.1 unknown user' }] },
  });
}

describe('Production infrastructure (e2e)', () => {
  let testApp: TestApp;
  let scenario: TenantScenario;
  let other: TenantScenario;
  const fetched: string[] = [];

  beforeAll(async () => {
    testApp = await createTestApp();
    testApp.app.get(SesWebhookController).fetcher = async (url: string) => {
      fetched.push(url);
      return { ok: true, status: 200, text: async () => PEM };
    };
  });

  beforeEach(async () => {
    await resetDatabase();
    fetched.length = 0;
    scenario = await createTenantScenario({ name: 'Acme Staffing' });
    other = await createTenantScenario({ name: 'Globex Talent' });
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  function post(body: string) {
    return supertest(testApp.server)
      .post(apiPath(testApp.prefix, '/email/webhooks/ses'))
      .set('content-type', 'text/plain; charset=UTF-8')
      .set('x-amz-sns-message-type', 'Notification')
      .send(body);
  }

  async function sentMessage(tenantId: string, sesId: string) {
    return getSystemPrisma().emailMessage.create({
      data: {
        tenantId,
        fromAddress: 'recruiter@example.test',
        toAddresses: ['gone@example.test'],
        subject: 'Hello',
        bodyText: 'Hi',
        status: 'SENT',
        sentAt: new Date(),
        providerMessageId: sesId,
      },
    });
  }

  async function optOuts(tenant: TenantScenario) {
    const http = new TestHttpClient(testApp.server, testApp.prefix);
    expect((await http.login(tenant.admin.email, TEST_PASSWORD)).status).toBe(200);
    return (await http.get('/email/opt-outs')).body.data.items as Array<{ email: string; source: string }>;
  }

  it('records a signed SES hard bounce in the sending workspace only', async () => {
    const message = await sentMessage(scenario.tenant.id, '0109018c-e2e-acme');
    await sentMessage(other.tenant.id, '0109018c-e2e-globex');

    const response = await post(JSON.stringify(signed({ Message: bounceFor('0109018c-e2e-acme', 'Gone@Example.test') })));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: { received: true, recorded: 1 } });
    expect(fetched).toEqual([CERT_URL]);

    const stored = await getSystemPrisma().emailMessage.findUniqueOrThrow({ where: { id: message.id } });
    expect(stored.status).toBe('BOUNCED');
    expect(stored.error).toContain('550 5.1.1');
    expect(await optOuts(scenario)).toEqual([expect.objectContaining({ email: 'gone@example.test', source: 'BOUNCE' })]);
    expect(await optOuts(other)).toHaveLength(0);
  });

  it('records transient bounces without suppressing the address', async () => {
    await sentMessage(scenario.tenant.id, '0109018c-e2e-soft');
    const response = await post(JSON.stringify(signed({ Message: bounceFor('0109018c-e2e-soft', 'gone@example.test', 'Transient') })));
    expect(response.status).toBe(200);
    expect(response.body.data.recorded).toBe(1);
    expect(await optOuts(scenario)).toHaveLength(0);
  });

  it('answers 200 with nothing recorded for an unknown message id', async () => {
    const response = await post(JSON.stringify(signed({ Message: bounceFor('not-ours', 'x@example.test') })));
    expect(response.status).toBe(200);
    expect(response.body.data.recorded).toBe(0);
  });

  it('refuses a forged signature, a foreign topic and a body that is not SNS', async () => {
    await sentMessage(scenario.tenant.id, '0109018c-e2e-forged');
    const genuine = signed({ Message: bounceFor('0109018c-e2e-forged', 'gone@example.test') });

    expect((await post(JSON.stringify({ ...genuine, Message: bounceFor('0109018c-e2e-forged', 'victim@example.test') }))).status).toBe(403);
    expect((await post(JSON.stringify(signed({ TopicArn: `${TOPIC}-other`, Message: genuine.Message })))).status).toBe(403);
    expect((await post(JSON.stringify({ ...genuine, SigningCertURL: 'https://evil.example.com/cert.pem' }))).status).toBe(403);
    expect((await post('hello')).status).toBe(422);

    expect(await optOuts(scenario)).toHaveLength(0);
  });

  it('confirms an SNS subscription by following its SNS link only', async () => {
    const subscribe = 'https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=x&Token=t';
    const ok = await post(JSON.stringify(signed({ Type: 'SubscriptionConfirmation', Message: 'You have chosen to subscribe', Token: 't', SubscribeURL: subscribe })));
    expect(ok.status).toBe(200);
    expect(fetched).toContain(subscribe);

    const hostile = await post(
      JSON.stringify(signed({ Type: 'SubscriptionConfirmation', Message: 'x', Token: 't', SubscribeURL: 'https://evil.example.com/confirm' })),
    );
    expect(hostile.status).toBe(403);
    expect(fetched).not.toContain('https://evil.example.com/confirm');
  });

  it('serves the status endpoint without a session', async () => {
    const response = await supertest(testApp.server).get(apiPath(testApp.prefix, '/status'));
    expect(response.status).toBe(200);
  });
});
