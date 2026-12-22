import { createSign, generateKeyPairSync } from 'node:crypto';

import { isSnsUrl, parseSnsMessage, sesBounces, stringToSign, verifySnsSignature, type SnsMessage } from './ses-notifications';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const CERT_URL = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-abc.pem';

function signed(message: Omit<SnsMessage, 'Signature' | 'SignatureVersion' | 'SigningCertURL'>, version: '1' | '2' = '2'): SnsMessage {
  const unsigned = { ...message, SignatureVersion: version, SigningCertURL: CERT_URL, Signature: '' } as SnsMessage;
  const signer = createSign(version === '2' ? 'RSA-SHA256' : 'RSA-SHA1');
  signer.update(stringToSign(unsigned));
  return { ...unsigned, Signature: signer.sign(privateKey, 'base64') };
}

const bounce = JSON.stringify({
  notificationType: 'Bounce',
  mail: { messageId: '0102018c-ses-id' },
  bounce: { bounceType: 'Permanent', bounceSubType: 'General', bouncedRecipients: [{ emailAddress: 'Gone@Example.com', diagnosticCode: 'smtp; 550 5.1.1 user unknown' }] },
});
const notification = {
  Type: 'Notification' as const,
  MessageId: 'm-1',
  TopicArn: 'arn:aws:sns:ap-south-1:123456789012:talentflow-ses',
  Message: bounce,
  Timestamp: '2026-12-23T10:00:00.000Z',
};
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const fetchCert = async (url: string) => {
  expect(url).toBe(CERT_URL);
  return pem;
};

describe('SNS signatures', () => {
  it('accepts a correctly signed notification (v1 and v2)', async () => {
    expect(await verifySnsSignature(signed(notification, '2'), fetchCert)).toBe(true);
    expect(await verifySnsSignature(signed(notification, '1'), fetchCert)).toBe(true);
  });

  it('refuses a tampered message, a foreign certificate host and an unknown version', async () => {
    const message = signed(notification);
    expect(await verifySnsSignature({ ...message, Message: bounce.replace('Gone', 'Other') }, fetchCert)).toBe(false);
    expect(await verifySnsSignature({ ...message, SigningCertURL: 'https://evil.example.com/cert.pem' }, fetchCert)).toBe(false);
    expect(await verifySnsSignature({ ...message, SigningCertURL: 'http://sns.ap-south-1.amazonaws.com/x.pem' }, fetchCert)).toBe(false);
    expect(await verifySnsSignature({ ...message, SignatureVersion: '3' as '2' }, fetchCert)).toBe(false);
  });

  it('only follows SNS-hosted HTTPS links', () => {
    expect(isSnsUrl('https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription')).toBe(true);
    expect(isSnsUrl('https://sns.us-east-1.amazonaws.com.evil.io/')).toBe(false);
    expect(isSnsUrl('https://sns.us-east-1.amazonaws.com/x', true)).toBe(false);
    expect(isSnsUrl(undefined)).toBe(false);
  });

  it('parses JSON bodies sent as text and rejects incomplete ones', () => {
    expect(parseSnsMessage(JSON.stringify(signed(notification)))?.Type).toBe('Notification');
    expect(parseSnsMessage('{"Type":"Notification"}')).toBeNull();
    expect(parseSnsMessage('not json')).toBeNull();
  });
});

describe('SES notifications', () => {
  it('turns permanent bounces into hard bounces, transient into soft, complaints into complaints', () => {
    expect(sesBounces(bounce)).toEqual([{ messageId: '0102018c-ses-id', email: 'gone@example.com', type: 'hard', reason: 'smtp; 550 5.1.1 user unknown' }]);
    const soft = JSON.parse(bounce);
    soft.bounce.bounceType = 'Transient';
    expect(sesBounces(JSON.stringify(soft))[0]?.type).toBe('soft');
    const complaint = JSON.stringify({ eventType: 'Complaint', mail: { messageId: 'id-2' }, complaint: { complaintFeedbackType: 'abuse', complainedRecipients: [{ emailAddress: 'a@b.co' }] } });
    expect(sesBounces(complaint)).toEqual([{ messageId: 'id-2', email: 'a@b.co', type: 'complaint', reason: 'Spam complaint (abuse)' }]);
    expect(sesBounces(JSON.stringify({ notificationType: 'Delivery', mail: { messageId: 'x' } }))).toEqual([]);
    expect(sesBounces('nope')).toEqual([]);
  });
});
