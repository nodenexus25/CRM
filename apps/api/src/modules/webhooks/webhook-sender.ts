import { createHmac } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';

import { parseWebhookUrl, safeLookup } from './webhook-target';

/** The first bytes of the receiver's answer are kept for the delivery log. */
export const RESPONSE_BODY_LIMIT = 2048;

export interface WebhookResponse {
  status: number;
  body: string;
  durationMs: number;
}

export class WebhookSendError extends Error {
  constructor(
    message: string,
    readonly durationMs: number,
  ) {
    super(message);
    this.name = 'WebhookSendError';
  }
}

/** `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>` — Stripe-style, so receivers know the pattern. */
export function signWebhook(secret: string, timestamp: number, body: string): string {
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

export interface SendOptions {
  timeoutMs: number;
  allowPrivate: boolean;
}

/**
 * One POST to a webhook URL. No redirects (a 3xx is an answer, not a hop), a
 * hard timeout, the SSRF-safe DNS lookup, and a capped response read.
 */
export async function sendWebhook(
  rawUrl: string,
  body: string,
  headers: Record<string, string>,
  options: SendOptions,
): Promise<WebhookResponse> {
  const started = Date.now();
  const url = parseWebhookUrl(rawUrl, options.allowPrivate);
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;

  return await new Promise<WebhookResponse>((resolve, reject) => {
    const fail = (message: string): void => reject(new WebhookSendError(message, Date.now() - started));

    const outgoing = request(
      url,
      {
        method: 'POST',
        lookup: safeLookup(options.allowPrivate) as never,
        timeout: options.timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(body)),
          'User-Agent': 'TalentFlow-Webhooks/1.0',
          ...headers,
        },
      },
      (response: IncomingMessage) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          if (size < RESPONSE_BODY_LIMIT) chunks.push(chunk);
          size += chunk.length;
          if (size > 64 * 1024) response.destroy();
        });
        const finish = (): void =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8').slice(0, RESPONSE_BODY_LIMIT),
            durationMs: Date.now() - started,
          });
        response.on('end', finish);
        response.on('close', finish);
        response.on('error', finish);
      },
    );

    outgoing.on('timeout', () => {
      outgoing.destroy();
      fail(`Timed out after ${Math.round(options.timeoutMs / 1000)} s`);
    });
    outgoing.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EWEBHOOKBLOCKED') return fail(error.message);
      fail(error.code ? `${error.code}: ${error.message}` : error.message);
    });
    outgoing.end(body);
  });
}
