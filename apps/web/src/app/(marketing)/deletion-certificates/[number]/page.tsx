'use client';

import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, SearchX } from 'lucide-react';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';

import type { DeletionCertificateView } from '@talentflow/types';
import { formatDate } from '@talentflow/ui';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api-client';

const NUMBER = /^DC-\d{4}-\d{6}$/;

/** Public check of a workspace deletion certificate against the platform's record. */
export default function DeletionCertificatePage() {
  const params = useParams();
  const router = useRouter();
  const raw = typeof params.number === 'string' ? decodeURIComponent(params.number) : '';
  const number = NUMBER.test(raw) ? raw : null;
  const [input, setInput] = useState(number ?? '');

  const certificate = useQuery({
    queryKey: ['deletion-certificate', number],
    queryFn: () => api.get<DeletionCertificateView>(`/deletion-certificates/${number}`, { skipAuthRetry: true }),
    enabled: Boolean(number),
    retry: false,
  });

  return (
    <div className="container max-w-2xl py-20">
      <h1 className="text-3xl font-semibold tracking-tight">Verify a deletion certificate</h1>
      <p className="mt-2 text-muted-foreground">
        When a workspace is deleted, TalentFlow issues a numbered certificate. Enter its number to see the platform’s
        record.
      </p>

      <form
        className="mt-8 flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          router.push(`/deletion-certificates/${encodeURIComponent(input.trim().toUpperCase())}`);
        }}
      >
        <div className="flex-1 space-y-1.5">
          <Label htmlFor="certificate-number">Certificate number</Label>
          <Input id="certificate-number" placeholder="DC-2026-000123" value={input} onChange={(e) => setInput(e.target.value)} />
        </div>
        <Button type="submit">Verify</Button>
      </form>

      <div className="mt-8">
        {certificate.isLoading ? <Skeleton className="h-48 w-full" /> : null}
        {certificate.isError || (raw && raw !== 'verify' && !number) ? (
          <Card>
            <CardContent className="flex items-center gap-3 p-6 text-sm">
              <SearchX className="size-5 text-destructive" aria-hidden="true" />
              No certificate with that number exists.
            </CardContent>
          </Card>
        ) : null}
        {certificate.data ? (
          <Card data-testid="certificate">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <BadgeCheck className="size-5 text-success" aria-hidden="true" />
                Certificate {certificate.data.number} is genuine
              </CardTitle>
              <CardDescription>
                The workspace “{certificate.data.tenantName}” ({certificate.data.tenantSlug}) was permanently deleted on{' '}
                {formatDate(certificate.data.executedAt, 'DD MMM YYYY')}.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
                <dt className="text-muted-foreground">Requested</dt>
                <dd>
                  {formatDate(certificate.data.requestedAt, 'DD MMM YYYY')} by {certificate.data.requestedBy}
                </dd>
                {Object.entries(certificate.data.counts)
                  .filter(([, count]) => count > 0)
                  .map(([label, count]) => (
                    <div key={label} className="contents">
                      <dt className="text-muted-foreground">{label.replace(/([A-Z])/g, ' $1').toLowerCase()} removed</dt>
                      <dd>{count.toLocaleString()}</dd>
                    </div>
                  ))}
              </dl>
              {typeof certificate.data.retained.reason === 'string' ? (
                <p className="text-muted-foreground">{certificate.data.retained.reason}</p>
              ) : null}
              <p className="break-all font-mono text-xs text-muted-foreground">SHA-256 {certificate.data.sha256}</p>
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
