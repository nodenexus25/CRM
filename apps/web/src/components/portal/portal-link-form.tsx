'use client';

import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';

/** Asks for a candidate-portal link. The answer is the same whether or not the address is known. */
export function PortalLinkForm({ tenantSlug, brandColor }: { tenantSlug: string; brandColor: string }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.post(`/public/portal/request-link/${tenantSlug}`, { email: email.trim() }, { skipAuthRetry: true });
      setSent(true);
    } catch (caught) {
      setError(describeApiError(caught));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <p className="mt-6 rounded-md border p-4 text-sm" role="status">
        Thanks. If {email.trim()} has applied with us, a link is on its way. It works for 24 hours.
      </p>
    );
  }

  return (
    <form onSubmit={submit} className="mt-6 space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="portal-email">Email address</Label>
        <Input id="portal-email" type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit" disabled={busy} style={{ backgroundColor: brandColor }}>
        Email me a link
      </Button>
    </form>
  );
}
