'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fingerprint, Globe, KeyRound, Lock, Save, ShieldCheck, Timer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import type { SecurityPolicyView, SsoProtocol, UpdateSecurityPolicyRequest } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { ApiError, describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

interface Draft {
  require2fa: boolean;
  ipAllowlist: string;
  passwordMinLength: string;
  passwordBreachCheck: boolean;
  passwordMaxAgeDays: string;
  sessionMaxAgeDays: string;
  candidateRetentionMonths: string;
  auditRetentionDays: string;
  ssoProtocol: SsoProtocol | 'NONE';
  samlEntityId: string;
  samlSsoUrl: string;
  samlCertificate: string;
  oidcIssuer: string;
  oidcClientId: string;
  oidcClientSecret: string;
}

function toDraft(view: SecurityPolicyView): Draft {
  return {
    require2fa: view.require2fa,
    ipAllowlist: view.ipAllowlist.join('\n'),
    passwordMinLength: String(view.passwordMinLength),
    passwordBreachCheck: view.passwordBreachCheck,
    passwordMaxAgeDays: view.passwordMaxAgeDays ? String(view.passwordMaxAgeDays) : '',
    sessionMaxAgeDays: view.sessionMaxAgeDays ? String(view.sessionMaxAgeDays) : '',
    candidateRetentionMonths: view.candidateRetentionMonths ? String(view.candidateRetentionMonths) : '',
    auditRetentionDays: view.auditRetentionDays ? String(view.auditRetentionDays) : '',
    ssoProtocol: view.sso.protocol ?? 'NONE',
    samlEntityId: view.sso.saml.entityId,
    samlSsoUrl: view.sso.saml.ssoUrl,
    samlCertificate: view.sso.saml.certificate,
    oidcIssuer: view.sso.oidc.issuer,
    oidcClientId: view.sso.oidc.clientId,
    oidcClientSecret: '',
  };
}

const optionalInt = (value: string) => (value.trim() ? Number.parseInt(value, 10) : null);

function toRequest(draft: Draft): UpdateSecurityPolicyRequest {
  return {
    require2fa: draft.require2fa,
    ipAllowlist: draft.ipAllowlist
      .split(/[\n,]+/)
      .map((entry) => entry.trim())
      .filter(Boolean),
    passwordMinLength: Number.parseInt(draft.passwordMinLength, 10) || 10,
    passwordBreachCheck: draft.passwordBreachCheck,
    passwordMaxAgeDays: optionalInt(draft.passwordMaxAgeDays),
    sessionMaxAgeDays: optionalInt(draft.sessionMaxAgeDays),
    candidateRetentionMonths: optionalInt(draft.candidateRetentionMonths),
    auditRetentionDays: optionalInt(draft.auditRetentionDays),
    ssoProtocol: draft.ssoProtocol === 'NONE' ? null : draft.ssoProtocol,
    ...(draft.ssoProtocol === 'SAML'
      ? { saml: { entityId: draft.samlEntityId, ssoUrl: draft.samlSsoUrl, certificate: draft.samlCertificate } }
      : {}),
    ...(draft.ssoProtocol === 'OIDC'
      ? {
          oidc: {
            issuer: draft.oidcIssuer,
            clientId: draft.oidcClientId,
            ...(draft.oidcClientSecret ? { clientSecret: draft.oidcClientSecret } : {}),
          },
        }
      : {}),
  };
}

/** Workspace security policy (admins): 2FA requirement, IP allowlist, passwords, sessions, SSO, retention. */
export default function SecurityPolicyPage() {
  const { has } = useSession();
  const canManage = has('tenant:manage_settings');
  const queryClient = useQueryClient();
  const policy = useQuery({
    queryKey: queryKeys.security.policy,
    queryFn: () => api.get<SecurityPolicyView>('/security/policy'),
    enabled: canManage,
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (policy.data) setDraft(toDraft(policy.data));
  }, [policy.data]);

  const save = useMutation({
    mutationFn: (body: UpdateSecurityPolicyRequest) => api.put<SecurityPolicyView>('/security/policy', body),
    onSuccess: (view) => {
      queryClient.setQueryData(queryKeys.security.policy, view);
      setFieldErrors({});
      toast.success('Security policy saved');
    },
    onError: (error) => {
      if (error instanceof ApiError && error.issues.length) {
        setFieldErrors(Object.fromEntries(error.issues.map((issue) => [issue.path.split('.')[0] ?? issue.path, issue.message])));
      }
      toast.error(describeApiError(error));
    },
  });

  if (!canManage) {
    return <EmptyState icon={Lock} title="Admins only" description="Ask a workspace admin to change the security policy." />;
  }
  if (!policy.data || !draft) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const view = policy.data;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft({ ...draft, [key]: value });

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <PageHeader
        title="Security policy"
        description="Rules every member of this workspace signs in under."
        actions={
          <Button onClick={() => save.mutate(toRequest(draft))} loading={save.isPending}>
            <Save className="size-4" aria-hidden="true" />
            Save policy
          </Button>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-muted-foreground" aria-hidden="true" />
            Two-factor authentication
          </CardTitle>
          <CardDescription>
            When required, members without 2FA can only reach their security settings until they set it up.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="require-2fa">Require 2FA for every member</Label>
            <Switch id="require-2fa" checked={draft.require2fa} onCheckedChange={(on) => set('require2fa', on)} />
          </div>
          {view.membersWithoutTwoFactor > 0 ? (
            <p className="text-xs text-muted-foreground">
              {view.membersWithoutTwoFactor} member{view.membersWithoutTwoFactor === 1 ? ' has' : 's have'} not set up 2FA yet.
            </p>
          ) : null}
          {fieldErrors.require2fa ? (
            <Alert variant="destructive">
              <AlertDescription>
                {fieldErrors.require2fa}{' '}
                <Link href="/settings/security" className="font-medium underline">
                  Set up yours
                </Link>
              </AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Globe className="size-4 text-muted-foreground" aria-hidden="true" />
            IP allowlist
          </CardTitle>
          <CardDescription>
            Only these addresses can sign in or use the workspace. Leave empty to allow any network. Your address now:{' '}
            <code className="rounded bg-muted px-1">{view.yourIp ?? 'unknown'}</code>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Textarea
            id="ip-allowlist"
            rows={4}
            placeholder={'203.0.113.0/24\n2001:db8::/32\n198.51.100.7'}
            value={draft.ipAllowlist}
            onChange={(event) => set('ipAllowlist', event.target.value)}
            className="font-mono text-sm"
          />
          <p className="text-xs text-muted-foreground">One address or CIDR block per line. IPv4 and IPv6.</p>
          {fieldErrors.ipAllowlist ? <p className="text-xs text-destructive">{fieldErrors.ipAllowlist}</p> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />
            Passwords and sessions
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <NumberField id="pw-min" label="Minimum length" hint="10 to 128 characters" value={draft.passwordMinLength} onChange={(v) => set('passwordMinLength', v)} error={fieldErrors.passwordMinLength} />
          <NumberField id="pw-age" label="Expire passwords after (days)" hint="Empty = never. NIST advises against routine expiry." value={draft.passwordMaxAgeDays} onChange={(v) => set('passwordMaxAgeDays', v)} error={fieldErrors.passwordMaxAgeDays} />
          <NumberField id="session-age" label="Sign everyone out after (days)" hint="Empty = when the refresh token expires" value={draft.sessionMaxAgeDays} onChange={(v) => set('sessionMaxAgeDays', v)} error={fieldErrors.sessionMaxAgeDays} />
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <div>
              <Label htmlFor="pw-breach">Block breached passwords</Label>
              <p className="text-xs text-muted-foreground">Checked against Have I Been Pwned without sending the password.</p>
            </div>
            <Switch id="pw-breach" checked={draft.passwordBreachCheck} onCheckedChange={(on) => set('passwordBreachCheck', on)} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Timer className="size-4 text-muted-foreground" aria-hidden="true" />
            Data retention
          </CardTitle>
          <CardDescription>Applied every night. Erased candidates keep their placements and figures, without personal data.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <NumberField id="retention-candidates" label="Erase inactive candidates after (months)" hint="Empty = keep. 6 to 240." value={draft.candidateRetentionMonths} onChange={(v) => set('candidateRetentionMonths', v)} error={fieldErrors.candidateRetentionMonths} />
          <NumberField id="retention-audit" label="Keep the audit log for (days)" hint={`Empty = your plan’s ${view.planAuditRetentionDays} days. You can only shorten it (minimum 90).`} value={draft.auditRetentionDays} onChange={(v) => set('auditRetentionDays', v)} error={fieldErrors.auditRetentionDays} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Fingerprint className="size-4 text-muted-foreground" aria-hidden="true" />
            Single sign-on
            <Badge variant="muted">Coming soon</Badge>
          </CardTitle>
          <CardDescription>
            Save your identity provider’s details now; SAML and OIDC sign-in is switched on with you during Enterprise onboarding.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-xs space-y-1.5">
            <Label htmlFor="sso-protocol">Protocol</Label>
            <Select value={draft.ssoProtocol} onValueChange={(value) => set('ssoProtocol', value as Draft['ssoProtocol'])}>
              <SelectTrigger id="sso-protocol">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="NONE">Not configured</SelectItem>
                <SelectItem value="SAML">SAML 2.0</SelectItem>
                <SelectItem value="OIDC">OpenID Connect</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {draft.ssoProtocol === 'SAML' ? (
            <div className="grid gap-4">
              <TextField id="saml-entity" label="IdP entity ID" value={draft.samlEntityId} onChange={(v) => set('samlEntityId', v)} />
              <TextField id="saml-url" label="IdP sign-in URL" value={draft.samlSsoUrl} onChange={(v) => set('samlSsoUrl', v)} error={fieldErrors.saml} />
              <div className="space-y-1.5">
                <Label htmlFor="saml-cert">IdP signing certificate (PEM)</Label>
                <Textarea id="saml-cert" rows={4} className="font-mono text-xs" value={draft.samlCertificate} onChange={(e) => set('samlCertificate', e.target.value)} />
              </div>
            </div>
          ) : null}
          {draft.ssoProtocol === 'OIDC' ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField id="oidc-issuer" label="Issuer URL" value={draft.oidcIssuer} onChange={(v) => set('oidcIssuer', v)} error={fieldErrors.oidc} />
              <TextField id="oidc-client" label="Client ID" value={draft.oidcClientId} onChange={(v) => set('oidcClientId', v)} />
              <TextField
                id="oidc-secret"
                label="Client secret"
                type="password"
                placeholder={view.sso.oidc.clientSecretSet ? 'Saved — enter to replace' : ''}
                value={draft.oidcClientSecret}
                onChange={(v) => set('oidcClientSecret', v)}
              />
            </div>
          ) : null}
          {draft.ssoProtocol !== 'NONE' ? (
            <dl className="grid gap-2 rounded-lg border bg-muted/40 p-3 text-xs">
              <p className="font-medium">For your identity provider</p>
              <div>
                <dt className="text-muted-foreground">Entity ID / audience</dt>
                <dd className="font-mono">{view.sso.serviceProvider.entityId}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{draft.ssoProtocol === 'SAML' ? 'ACS URL' : 'Redirect URI'}</dt>
                <dd className="font-mono">{draft.ssoProtocol === 'SAML' ? view.sso.serviceProvider.acsUrl : view.sso.serviceProvider.redirectUri}</dd>
              </div>
            </dl>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

function NumberField(props: { id: string; label: string; hint: string; value: string; onChange: (value: string) => void; error?: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Input id={props.id} inputMode="numeric" value={props.value} onChange={(e) => props.onChange(e.target.value.replace(/[^\d]/g, ''))} className="max-w-32" />
      <p className="text-xs text-muted-foreground">{props.hint}</p>
      {props.error ? <p className="text-xs text-destructive">{props.error}</p> : null}
    </div>
  );
}

function TextField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  type?: string;
  placeholder?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Input id={props.id} type={props.type} placeholder={props.placeholder} value={props.value} onChange={(e) => props.onChange(e.target.value)} />
      {props.error ? <p className="text-xs text-destructive">{props.error}</p> : null}
    </div>
  );
}
