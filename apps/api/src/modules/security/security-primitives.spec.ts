import { randomBytes } from 'node:crypto';

import { toCsv } from '@/modules/compliance/data-export.service';

import { constantTimeEqual, decryptSecret, encryptSecret, keyedHash } from './crypto.util';
import { ipAllowed, normalizeIp, parseRange } from './ip-allowlist';
import { pwnedCount } from './password-policy.service';
import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  normalizeRecoveryCode,
  otpauthUri,
  stepAt,
  totpForStep,
  verifyTotp,
} from './totp';

describe('TOTP (RFC 6238, SHA-1)', () => {
  // RFC 6238 Appendix B secret "12345678901234567890"; 6-digit codes are the last six of the 8-digit vectors.
  const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
  const vectors: Array<[number, string]> = [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ];

  it.each(vectors)('at T=%i the code is %s', (seconds, code) => {
    expect(totpForStep(secret, stepAt(seconds * 1000))).toBe(code);
  });

  it('base32 round-trips', () => {
    const bytes = randomBytes(20);
    expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
    expect(base32Encode(Buffer.from('12345678901234567890'))).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('accepts ±1 step, refuses further drift and replays', () => {
    const now = 1_700_000_000_000;
    const step = stepAt(now);
    expect(verifyTotp(secret, totpForStep(secret, step), now)).toBe(step);
    expect(verifyTotp(secret, totpForStep(secret, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(secret, totpForStep(secret, step + 1), now)).toBe(step + 1);
    expect(verifyTotp(secret, totpForStep(secret, step - 2), now)).toBeNull();
    expect(verifyTotp(secret, totpForStep(secret, step), now, step)).toBeNull();
    expect(verifyTotp(secret, '12345', now)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now)).toBeNull();
  });

  it('builds an otpauth URI authenticator apps understand', () => {
    const uri = otpauthUri('TalentFlow', 'ana@acme.test', 'JBSWY3DPEHPK3PXP');
    expect(uri).toMatch(/^otpauth:\/\/totp\/TalentFlow%3Aana%40acme\.test\?/);
    expect(uri).toContain('secret=JBSWY3DPEHPK3PXP');
    expect(uri).toContain('issuer=TalentFlow');
    expect(uri).toContain('digits=6');
  });

  it('issues ten distinct recovery codes and normalises what users type', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(normalizeRecoveryCode(' ABCDE-fghjk ')).toBe('abcdefghjk');
  });
});

describe('secret sealing', () => {
  const key = randomBytes(32);

  it('round-trips and uses a fresh IV each time', () => {
    const a = encryptSecret('JBSWY3DPEHPK3PXP', key);
    const b = encryptSecret('JBSWY3DPEHPK3PXP', key);
    expect(a).not.toBe(b);
    expect(a.startsWith('v1.')).toBe(true);
    expect(decryptSecret(a, key)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('refuses a tampered ciphertext or the wrong key', () => {
    const sealed = encryptSecret('secret', key);
    const parts = sealed.split('.');
    const ct = Buffer.from(parts[3]!, 'base64');
    ct[0] = ct[0]! ^ 1;
    parts[3] = ct.toString('base64');
    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
    expect(() => decryptSecret(sealed, randomBytes(32))).toThrow();
  });

  it('keyed hashes are stable per key and differ across keys', () => {
    expect(keyedHash('ana@acme.test', key)).toBe(keyedHash('ana@acme.test', key));
    expect(keyedHash('ana@acme.test', key)).not.toBe(keyedHash('ana@acme.test', randomBytes(32)));
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('IP allowlist', () => {
  it('allows everything when empty', () => {
    expect(ipAllowed([], '198.51.100.9')).toBe(true);
  });

  it('matches IPv4 and IPv6 blocks, single addresses and mapped IPv4', () => {
    const list = ['203.0.113.0/24', '198.51.100.7', '2001:db8::/32'];
    expect(ipAllowed(list, '203.0.113.200')).toBe(true);
    expect(ipAllowed(list, '::ffff:203.0.113.5')).toBe(true);
    expect(ipAllowed(list, '198.51.100.7')).toBe(true);
    expect(ipAllowed(list, '198.51.100.8')).toBe(false);
    expect(ipAllowed(list, '2001:db8:1::5')).toBe(true);
    expect(ipAllowed(list, '2001:db9::1')).toBe(false);
  });

  it('refuses unknown client addresses and invalid entries', () => {
    expect(ipAllowed(['203.0.113.0/24'], null)).toBe(false);
    expect(ipAllowed(['203.0.113.0/24'], 'not-an-ip')).toBe(false);
    expect(() => parseRange('203.0.113.0/33')).toThrow();
    expect(() => parseRange('203.0.113.0/')).toThrow();
    expect(() => parseRange('example.com')).toThrow();
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1');
  });
});

describe('breached-password check (k-anonymity)', () => {
  // SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
  const respond = (body: string, status = 200) =>
    jest.fn(async (url: string) => {
      expect(url).toBe('https://api.pwnedpasswords.com/range/5BAA6');
      return new Response(body, { status });
    }) as unknown as typeof fetch;

  it('sends only the 5-character prefix and finds the suffix', async () => {
    const fetchImpl = respond('0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n1E4C9B93F3F0682250B6CF8331B7EE68FD8:9545824\r\n');
    await expect(pwnedCount('password', { timeoutMs: 1000, fetchImpl })).resolves.toBe(9545824);
  });

  it('returns 0 when the suffix is absent (padding rows included)', async () => {
    const fetchImpl = respond('0018A45C4D1DEF81644B54AB7F969B88D65:0\r\n');
    await expect(pwnedCount('password', { timeoutMs: 1000, fetchImpl })).resolves.toBe(0);
  });

  it('throws on an upstream error (the caller fails open)', async () => {
    await expect(pwnedCount('password', { timeoutMs: 1000, fetchImpl: respond('', 503) })).rejects.toThrow('503');
  });
});

describe('export CSV', () => {
  it('quotes, flattens and defuses spreadsheet formulas', () => {
    const csv = toCsv([
      { id: 'a', name: 'Ana, "AJ"', notes: '=HYPERLINK("x")', tags: ['x', 'y'], at: new Date('2026-01-02T03:04:05Z') },
      { id: 'b', extra: null },
    ]);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('id,name,notes,tags,at,extra');
    expect(lines[1]).toBe('a,"Ana, ""AJ""","\'=HYPERLINK(""x"")","[""x"",""y""]",2026-01-02T03:04:05.000Z,');
    expect(lines[2]).toBe('b,,,,,');
  });
});
