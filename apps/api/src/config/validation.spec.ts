import { envSchema } from './validation';

const production = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://app@db/talentflow',
  DATABASE_SYSTEM_URL: 'postgresql://system@db/talentflow',
  JWT_ACCESS_SECRET: 'a'.repeat(48),
  JWT_REFRESH_SECRET: 'b'.repeat(48),
  SECURITY_ENCRYPTION_KEY: 'c'.repeat(64),
};

const base = { DATABASE_URL: 'postgresql://x@y/z', JWT_ACCESS_SECRET: 'a'.repeat(48), JWT_REFRESH_SECRET: 'b'.repeat(48) };

function issues(env: Record<string, string>): string[] {
  const result = envSchema.safeParse(env);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
}

describe('env flags', () => {
  it('reads "false" as false, so production refuses insecure cookies', () => {
    expect(issues({ ...production, COOKIE_SECURE: 'false' })).toContain('COOKIE_SECURE');
    expect(issues({ ...production })).toContain('COOKIE_SECURE');
    expect(issues({ ...production, COOKIE_SECURE: 'true' })).not.toContain('COOKIE_SECURE');
  });

  it('applies defaults and rejects anything but true/false', () => {
    const parsed = envSchema.parse(base);
    expect(parsed.S3_FORCE_PATH_STYLE).toBe(true);
    expect(parsed.SMTP_SECURE).toBe(false);
    expect(envSchema.parse({ ...base, S3_FORCE_PATH_STYLE: 'false' }).S3_FORCE_PATH_STYLE).toBe(false);
    expect(issues({ ...base, SMTP_SECURE: 'yes' })).toContain('SMTP_SECURE');
  });

  it('knows the process roles', () => {
    expect(envSchema.parse(base).PROCESS_ROLE).toBe('all');
    expect(issues({ ...base, PROCESS_ROLE: 'scheduler' })).toContain('PROCESS_ROLE');
  });
});
