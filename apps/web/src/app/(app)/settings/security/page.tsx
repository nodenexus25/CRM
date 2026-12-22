'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, KeyRound, Laptop, LogOut, ShieldAlert, ShieldCheck, Smartphone } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import type {
  SessionItem,
  TrustedDeviceItem,
  TwoFactorEnrollment,
  TwoFactorRecoveryCodes,
  TwoFactorStatus,
} from '@talentflow/types';
import { formatDate } from '@talentflow/ui';

import { PasswordInput } from '@/components/auth/password-input';
import { PageHeader } from '@/components/shell/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

/** The signed-in member's own security: two-factor, sessions and remembered devices. */
export default function SecuritySettingsPage() {
  const params = useSearchParams();
  const required = params.get('required') === '2fa';

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <PageHeader
        title="Security"
        description="Protect your sign-in with a second factor, and see where your account is signed in."
      />
      {required ? (
        <Alert variant="destructive">
          <ShieldAlert aria-hidden="true" />
          <AlertDescription>
            Your workspace requires two-factor authentication. Set it up below to keep using TalentFlow.
          </AlertDescription>
        </Alert>
      ) : null}
      <TwoFactorCard />
      <SessionsCard />
      <TrustedDevicesCard />
    </div>
  );
}

function TwoFactorCard() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: queryKeys.security.twoFactor,
    queryFn: () => api.get<TwoFactorStatus>('/security/2fa'),
  });
  const [enrollment, setEnrollment] = useState<TwoFactorEnrollment | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [disableOpen, setDisableOpen] = useState(false);

  const begin = useMutation({
    mutationFn: () => api.post<TwoFactorEnrollment>('/security/2fa/enroll'),
    onSuccess: setEnrollment,
    onError: (error) => toast.error(describeApiError(error)),
  });

  const [regenerateOpen, setRegenerateOpen] = useState(false);

  const data = status.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-muted-foreground" aria-hidden="true" />
          Two-factor authentication
          {data?.enabled ? <Badge variant="success">On</Badge> : data ? <Badge variant="muted">Off</Badge> : null}
        </CardTitle>
        <CardDescription>
          After your password, TalentFlow asks for a 6-digit code from an authenticator app (Google Authenticator,
          Microsoft Authenticator, 1Password, Authy…). A stolen password alone is then not enough.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {status.isPending ? <Skeleton className="h-10 w-64" /> : null}
        {data && !data.enabled && !enrollment ? (
          <Button onClick={() => begin.mutate()} loading={begin.isPending}>
            <Smartphone className="size-4" aria-hidden="true" />
            Set up two-factor authentication
          </Button>
        ) : null}

        {enrollment ? (
          <EnrollmentPanel
            enrollment={enrollment}
            onCancel={() => setEnrollment(null)}
            onConfirmed={(recoveryCodes) => {
              setEnrollment(null);
              setCodes(recoveryCodes);
              void queryClient.invalidateQueries({ queryKey: queryKeys.security.all });
            }}
          />
        ) : null}

        {data?.enabled ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm">
              <p>
                On since {data.enabledAt ? formatDate(data.enabledAt, 'DD MMM YYYY') : '—'} ·{' '}
                <span className={data.recoveryCodesRemaining <= 2 ? 'font-medium text-destructive' : ''}>
                  {data.recoveryCodesRemaining} recovery code{data.recoveryCodesRemaining === 1 ? '' : 's'} left
                </span>
              </p>
              {data.required ? (
                <p className="text-xs text-muted-foreground">Your workspace requires it, so it cannot be turned off.</p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => setRegenerateOpen(true)}>
                <KeyRound className="size-4" aria-hidden="true" />
                New recovery codes
              </Button>
              {!data.required ? (
                <Button variant="outline" size="sm" className="text-destructive" onClick={() => setDisableOpen(true)}>
                  Turn off
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </CardContent>

      <RecoveryCodesDialog codes={codes} onClose={() => setCodes(null)} />
      <DisableDialog open={disableOpen} onOpenChange={setDisableOpen} />
      <RegenerateDialog
        open={regenerateOpen}
        onOpenChange={setRegenerateOpen}
        onCodes={(recoveryCodes) => {
          setCodes(recoveryCodes);
          void queryClient.invalidateQueries({ queryKey: queryKeys.security.twoFactor });
        }}
      />
    </Card>
  );
}

function EnrollmentPanel({
  enrollment,
  onCancel,
  onConfirmed,
}: {
  enrollment: TwoFactorEnrollment;
  onCancel: () => void;
  onConfirmed: (codes: string[]) => void;
}) {
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void QRCode.toDataURL(enrollment.otpauthUri, { margin: 1, width: 192, errorCorrectionLevel: 'M' }).then((url) => {
      if (active) setQr(url);
    });
    return () => {
      active = false;
    };
  }, [enrollment.otpauthUri]);

  const confirm = useMutation({
    mutationFn: () => api.post<TwoFactorRecoveryCodes>('/security/2fa/confirm', { code: code.replace(/\s+/g, '') }),
    onSuccess: (result) => {
      toast.success('Two-factor authentication is on');
      onConfirmed(result.recoveryCodes);
    },
    onError: (caught) => setError(describeApiError(caught, 'That code did not match. Check the time on your phone and try again.')),
  });

  const grouped = enrollment.secret.match(/.{1,4}/g)?.join(' ') ?? enrollment.secret;

  return (
    <div className="grid gap-6 rounded-lg border p-4 sm:grid-cols-[auto_1fr]">
      <div className="flex flex-col items-center gap-2">
        {qr ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={qr} alt="QR code for your authenticator app" width={192} height={192} className="rounded-md border bg-white" />
        ) : (
          <Skeleton className="size-48" />
        )}
      </div>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          if (!/^\d{6}$/.test(code.replace(/\s+/g, ''))) {
            setError('Enter the 6-digit code your app shows.');
            return;
          }
          confirm.mutate();
        }}
      >
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Scan the QR code with your authenticator app.</li>
          <li>Or enter this key by hand:</li>
        </ol>
        <div className="flex items-center gap-2">
          <code className="rounded bg-muted px-2 py-1 font-mono text-sm" data-testid="totp-secret" data-secret={enrollment.secret}>
            {grouped}
          </code>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Copy key"
            onClick={() => void navigator.clipboard?.writeText(enrollment.secret).then(() => toast.success('Key copied'))}
          >
            <Copy className="size-4" aria-hidden="true" />
          </Button>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="totp-confirm">Code from the app</Label>
          <Input
            id="totp-confirm"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="123456"
            maxLength={8}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            className="max-w-40 font-mono tracking-widest"
          />
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>
        <div className="flex gap-2">
          <Button type="submit" loading={confirm.isPending}>
            Turn on
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}

function RecoveryCodesDialog({ codes, onClose }: { codes: string[] | null; onClose: () => void }) {
  const { user } = useSession();
  const text = codes?.join('\n') ?? '';
  const download = () => {
    const blob = new Blob([`TalentFlow recovery codes for ${user?.email ?? 'your account'}\nEach code works once.\n\n${text}\n`], {
      type: 'text/plain',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'talentflow-recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={codes !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Save your recovery codes</DialogTitle>
          <DialogDescription>
            If you lose your phone, each of these codes signs you in once. They are shown only now — store them in a
            password manager or print them.
          </DialogDescription>
        </DialogHeader>
        <ul className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/40 p-4 font-mono text-sm" data-testid="recovery-codes">
          {codes?.map((code) => <li key={code}>{code}</li>)}
        </ul>
        <DialogFooter className="gap-2 sm:justify-between">
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => void navigator.clipboard?.writeText(text).then(() => toast.success('Codes copied'))}>
              <Copy className="size-4" aria-hidden="true" />
              Copy
            </Button>
            <Button variant="outline" size="sm" onClick={download}>
              <Download className="size-4" aria-hidden="true" />
              Download
            </Button>
          </div>
          <Button onClick={onClose}>I have saved them</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RegenerateDialog({
  open,
  onOpenChange,
  onCodes,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCodes: (codes: string[]) => void;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const regenerate = useMutation({
    mutationFn: () => api.post<TwoFactorRecoveryCodes>('/security/2fa/recovery-codes', { code: code.replace(/\s+/g, '') }),
    onSuccess: (result) => {
      onOpenChange(false);
      setCode('');
      onCodes(result.recoveryCodes);
    },
    onError: (caught) => setError(describeApiError(caught)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create new recovery codes?</DialogTitle>
          <DialogDescription>Your current recovery codes stop working. Enter a code from your app to confirm.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="regenerate-code">Current code</Label>
          <Input id="regenerate-code" inputMode="numeric" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} className="max-w-40 font-mono" />
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={regenerate.isPending} disabled={!code} onClick={() => regenerate.mutate()}>
            Create new codes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DisableDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const disable = useMutation({
    mutationFn: () => api.post<TwoFactorStatus>('/security/2fa/disable', { password, code: code.replace(/\s+/g, '') }),
    onSuccess: () => {
      toast.success('Two-factor authentication is off');
      onOpenChange(false);
      setPassword('');
      setCode('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.security.all });
    },
    onError: (caught) => setError(describeApiError(caught)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Turn off two-factor authentication?</DialogTitle>
          <DialogDescription>Your account will be protected by your password only. Confirm it’s you.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="disable-password">Password</Label>
            <PasswordInput id="disable-password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="disable-code">Current code</Label>
            <Input id="disable-code" inputMode="numeric" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} className="max-w-40 font-mono" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" loading={disable.isPending} disabled={!password || !code} onClick={() => disable.mutate()}>
            Turn off
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SessionsCard() {
  const queryClient = useQueryClient();
  const sessions = useQuery({
    queryKey: queryKeys.security.sessions,
    queryFn: () => api.get<SessionItem[]>('/security/sessions'),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete<{ revoked: true }>(`/security/sessions/${id}`),
    onSuccess: () => {
      toast.success('Signed out of that session');
      void queryClient.invalidateQueries({ queryKey: queryKeys.security.sessions });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });
  const revokeOthers = useMutation({
    mutationFn: () => api.post<{ revoked: number }>('/security/sessions/revoke-others'),
    onSuccess: (result) => {
      toast.success(result.revoked ? `Signed out of ${result.revoked} other session${result.revoked === 1 ? '' : 's'}` : 'No other sessions');
      void queryClient.invalidateQueries({ queryKey: queryKeys.security.sessions });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  const others = sessions.data?.filter((session) => !session.current).length ?? 0;

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2">
            <Laptop className="size-4 text-muted-foreground" aria-hidden="true" />
            Where you’re signed in
          </CardTitle>
          <CardDescription>Sign out of any session you don’t recognise; it stops working within seconds.</CardDescription>
        </div>
        {others > 0 ? (
          <Button variant="outline" size="sm" loading={revokeOthers.isPending} onClick={() => revokeOthers.mutate()}>
            <LogOut className="size-4" aria-hidden="true" />
            Sign out everywhere else
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        {sessions.isPending ? <Skeleton className="h-16 w-full" /> : null}
        <ul className="divide-y" data-testid="sessions">
          {sessions.data?.map((session) => (
            <li key={session.id} className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0 text-sm">
                <p className="flex items-center gap-2 font-medium">
                  {session.device}
                  {session.current ? <Badge variant="success">This device</Badge> : null}
                  {session.authMethod?.includes('totp') || session.authMethod?.includes('recovery') ? (
                    <Badge variant="muted">2FA</Badge>
                  ) : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  {session.ip ?? 'Unknown IP'} · signed in {formatDate(session.startedAt, 'DD MMM YYYY, HH:mm')} · last active{' '}
                  {formatDate(session.lastActiveAt, 'DD MMM, HH:mm')}
                </p>
              </div>
              {!session.current ? (
                <Button variant="ghost" size="sm" loading={revoke.isPending && revoke.variables === session.id} onClick={() => revoke.mutate(session.id)}>
                  Sign out
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function TrustedDevicesCard() {
  const queryClient = useQueryClient();
  const devices = useQuery({
    queryKey: queryKeys.security.trustedDevices,
    queryFn: () => api.get<TrustedDeviceItem[]>('/security/trusted-devices'),
  });
  const forget = useMutation({
    mutationFn: (id: string) => api.delete<{ revoked: true }>(`/security/trusted-devices/${id}`),
    onSuccess: () => {
      toast.success('Device forgotten — it will ask for a code next time');
      void queryClient.invalidateQueries({ queryKey: queryKeys.security.trustedDevices });
    },
    onError: (error) => toast.error(describeApiError(error)),
  });

  if (!devices.data?.length) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Smartphone className="size-4 text-muted-foreground" aria-hidden="true" />
          Remembered devices
        </CardTitle>
        <CardDescription>These browsers skip the 2FA code until the date shown.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {devices.data.map((device) => (
            <li key={device.id} className="flex items-center justify-between gap-4 py-3 text-sm">
              <div>
                <p className="font-medium">{device.label ?? 'Browser'}</p>
                <p className="text-xs text-muted-foreground">
                  {device.ip ?? 'Unknown IP'} · until {formatDate(device.expiresAt, 'DD MMM YYYY')}
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => forget.mutate(device.id)}>
                Forget
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
