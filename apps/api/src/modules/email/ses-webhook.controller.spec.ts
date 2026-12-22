import { createSign, generateKeyPairSync } from 'node:crypto';

import type { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

import { ForbiddenError, ValidationError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';

import type { EmailTrackingService } from './email-tracking.service';
import { stringToSign, type SnsMessage } from './ses-notifications';
import { SesWebhookController } from './ses-webhook.controller';

const TOPIC = 'arn:aws:sns:ap-south-1:123456789012:talentflow-ses';
const CERT_URL = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-abc.pem';
const SUBSCRIBE_URL = 'https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&Token=t';
// SNS serves an X.509 certificate; verify() takes a bare public key just the same.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();

function sign(fields: Partial<SnsMessage>): SnsMessage {
  const message = {
    MessageId: 'm-1',
    TopicArn: TOPIC,
    Timestamp: '2026-12-23T10:00:00.000Z',
    SignatureVersion: '2',
    SigningCertURL: CERT_URL,
    Signature: '',
    ...fields,
  } as SnsMessage;
  const signer = createSign('RSA-SHA256');
  signer.update(stringToSign(message));
  return { ...message, Signature: signer.sign(privateKey, 'base64') };
}

function setup() {
  const recordBounce = jest.fn().mockResolvedValue({ matched: true });
  const config = { get: () => ({ snsTopicArns: [TOPIC], configurationSet: null }) } as unknown as ConfigService<AppConfig, true>;
  const controller = new SesWebhookController({ recordBounce } as unknown as EmailTrackingService, config);
  const fetched: string[] = [];
  controller.fetcher = jest.fn(async (url: string) => {
    fetched.push(url);
    return { ok: true, status: 200, text: async () => PEM };
  });
  const post = (body: unknown) => controller.ses({ body } as Request);
  return { controller, recordBounce, fetched, post };
}

const bounceMessage = JSON.stringify({
  notificationType: 'Bounce',
  mail: { messageId: 'ses-1' },
  bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'a@example.com' }, { emailAddress: 'b@example.com' }] },
});

describe('SesWebhookController', () => {
  it('records every bounced recipient of a signed notification, fetching the certificate once', async () => {
    const { recordBounce, fetched, post } = setup();
    const body = JSON.stringify(sign({ Type: 'Notification', Message: bounceMessage }));
    expect(await post(body)).toEqual({ received: true, recorded: 2 });
    expect(await post(body)).toEqual({ received: true, recorded: 2 });
    expect(recordBounce).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'ses-1', email: 'a@example.com', type: 'hard' }));
    expect(fetched).toEqual([CERT_URL]);
  });

  it('confirms a subscription by following the SNS link', async () => {
    const { fetched, post } = setup();
    const body = sign({ Type: 'SubscriptionConfirmation', Message: 'confirm', Token: 't', SubscribeURL: SUBSCRIBE_URL });
    expect(await post(JSON.stringify(body))).toEqual({ received: true, recorded: 0 });
    expect(fetched).toEqual([CERT_URL, SUBSCRIBE_URL]);
  });

  it('refuses unknown topics, bad signatures and non-SNS bodies', async () => {
    const { recordBounce, post } = setup();
    await expect(post(JSON.stringify(sign({ Type: 'Notification', Message: bounceMessage, TopicArn: `${TOPIC}-other` })))).rejects.toBeInstanceOf(ForbiddenError);
    const forged = { ...sign({ Type: 'Notification', Message: bounceMessage }), Message: bounceMessage.replace('a@', 'z@') };
    await expect(post(JSON.stringify(forged))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(post('hello')).rejects.toBeInstanceOf(ValidationError);
    expect(recordBounce).not.toHaveBeenCalled();
  });
});
