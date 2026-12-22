'use client';

import { AlertCircle, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import type { AuthSessionResponse, LoginChallenge } from '@talentflow/types';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';

interface TwoFactorStepProps {
  challenge: LoginChallenge;
  onSignedIn: (session: AuthSessionResponse) => void;
  onCancel: () => void;
  /** Offer "don't ask again on this device" (never for the platform console). */
  allowRemember?: boolean;
}

/** Second sign-in step: a code from the authenticator app, or a recovery code. */
export function TwoFactorStep({ challenge, onSignedIn, onCancel, allowRemember = true }: TwoFactorStepProps) {
  const [mode, setMode] = useState<'code' | 'recovery'>('code');
  const [value, setValue] = useState('');
  const [rememberDevice, setRememberDevice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const trimmed = value.replace(/\s+/g, '');
    if (mode === 'code' && !/^\d{6}$/.test(trimmed)) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setPending(true);
    try {
      const session = await api.post<AuthSessionResponse>(
        '/auth/login/2fa',
        {
          challengeToken: challenge.challengeToken,
          ...(mode === 'code' ? { code: trimmed } : { recoveryCode: value.trim() }),
          rememberDevice: allowRemember && rememberDevice,
        },
        { skipAuthRetry: true },
      );
      onSignedIn(session);
    } catch (caught) {
      setError(describeApiError(caught, 'That code did not work. Try again.'));
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3">
        <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">
          {mode === 'code'
            ? 'Open your authenticator app and enter the 6-digit code for TalentFlow.'
            : 'Enter one of the recovery codes you saved when you set up two-factor authentication. Each code works once.'}
        </p>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-2">
        <Label htmlFor="two-factor-code">{mode === 'code' ? 'Authentication code' : 'Recovery code'}</Label>
        <Input
          id="two-factor-code"
          autoFocus
          autoComplete="one-time-code"
          inputMode={mode === 'code' ? 'numeric' : 'text'}
          placeholder={mode === 'code' ? '123456' : 'xxxxx-xxxxx'}
          maxLength={mode === 'code' ? 8 : 16}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          className="font-mono tracking-widest"
        />
      </div>

      {allowRemember ? (
      <div className="flex items-center gap-2">
        <Checkbox id="remember-device" checked={rememberDevice} onCheckedChange={(checked) => setRememberDevice(checked === true)} />
        <Label htmlFor="remember-device" className="text-sm font-normal text-muted-foreground">
          Don’t ask again on this device for 30 days
        </Label>
      </div>
      ) : null}

      <Button type="submit" className="w-full" loading={pending}>
        Verify and sign in
      </Button>

      <div className="flex items-center justify-between text-xs">
        <button
          type="button"
          className="font-medium text-primary hover:underline"
          onClick={() => {
            setMode(mode === 'code' ? 'recovery' : 'code');
            setValue('');
            setError(null);
          }}
        >
          {mode === 'code' ? 'Use a recovery code instead' : 'Use the authenticator app'}
        </button>
        <button type="button" className="text-muted-foreground hover:underline" onClick={onCancel}>
          Back to sign in
        </button>
      </div>
    </form>
  );
}
