import { providerMessageId } from './mailer.service';

describe('providerMessageId', () => {
  it('takes the SES message id from the SMTP 250 response', () => {
    expect(
      providerMessageId({
        messageId: '<local@talentflow>',
        response: '250 Ok 0109018c1a2b3c4d-1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d-000000',
      }),
    ).toBe('0109018c1a2b3c4d-1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d-000000');
  });

  it('falls back to the Message-ID header for other servers', () => {
    expect(providerMessageId({ messageId: '<abc@mail.example>', response: '250 2.0.0 Ok: queued as 1234' })).toBe('abc@mail.example');
    expect(providerMessageId({})).toBeNull();
  });
});
