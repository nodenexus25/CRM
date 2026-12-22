'use client';

import { useQuery } from '@tanstack/react-query';
import { Building2, Search } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import type { Paginated, TenantDirectoryItem, TenantDirectoryQuery } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { dateOnly, formatUsd, QueryState } from './console-ui';

const STATUSES: Array<TenantDirectoryQuery['status']> = ['ALL', 'TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED'];
const SORTS: Array<{ value: TenantDirectoryQuery['sort']; label: string }> = [
  { value: 'created', label: 'Newest' },
  { value: 'mrr', label: 'MRR' },
  { value: 'health', label: 'Health (lowest first)' },
  { value: 'name', label: 'Name' },
];

export function statusVariant(status: string): 'success' | 'warning' | 'destructive' | 'info' | 'muted' {
  if (status === 'ACTIVE') return 'success';
  if (status === 'TRIAL' || status === 'TRIALING') return 'info';
  if (status === 'PAST_DUE') return 'warning';
  if (status === 'SUSPENDED' || status === 'CANCELLED') return 'destructive';
  return 'muted';
}

export function healthVariant(score: number | null): 'success' | 'warning' | 'destructive' | 'muted' {
  if (score === null) return 'muted';
  if (score >= 70) return 'success';
  if (score >= 40) return 'warning';
  return 'destructive';
}

export function TenantDirectory() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<TenantDirectoryQuery['status']>('ALL');
  const [sort, setSort] = useState<TenantDirectoryQuery['sort']>('created');
  const [page, setPage] = useState(1);
  const params = { q: search || undefined, status, sort, page, pageSize: 25 };

  const tenants = useQuery({
    queryKey: queryKeys.admin.tenants(params),
    queryFn: () => api.get<Paginated<TenantDirectoryItem>>('/admin/tenants', { query: params }),
  });
  const data = tenants.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Workspaces"
        description="Every customer workspace. MRR and health come from this month's snapshot."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Workspaces' }]}
      />

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(q.trim());
          setPage(1);
        }}
      >
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden="true" />
          <Input value={q} onChange={(event) => setQ(event.target.value)} placeholder="Name, slug, id or a member's email" aria-label="Search workspaces" className="pl-8" />
        </div>
        <Select value={status} onValueChange={(value) => { setStatus(value as TenantDirectoryQuery['status']); setPage(1); }}>
          <SelectTrigger className="w-40" aria-label="Status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUSES.map((value) => (
              <SelectItem key={value} value={value}>
                {value === 'ALL' ? 'All statuses' : value.replace('_', ' ').toLowerCase()}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={(value) => setSort(value as TenantDirectoryQuery['sort'])}>
          <SelectTrigger className="w-48" aria-label="Sort">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SORTS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="submit" variant="outline">Search</Button>
      </form>

      <QueryState isPending={tenants.isPending} error={tenants.error}>
        {!data || data.items.length === 0 ? (
          <EmptyState icon={Building2} title="No workspaces match" description="Try another search or status." />
        ) : (
          <>
            <div className="rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Workspace</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Plan</TableHead>
                    <TableHead className="text-right">MRR</TableHead>
                    <TableHead className="text-right">Seats / users</TableHead>
                    <TableHead className="text-right">Health</TableHead>
                    <TableHead>Last active</TableHead>
                    <TableHead>Created</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((tenant) => (
                    <TableRow key={tenant.id}>
                      <TableCell>
                        <Link href={`/admin/tenants/${tenant.id}`} className="font-medium text-primary hover:underline">
                          {tenant.name}
                        </Link>
                        <p className="font-mono text-xs text-muted-foreground">{tenant.slug}</p>
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(tenant.status)}>{tenant.status.replace('_', ' ').toLowerCase()}</Badge>
                      </TableCell>
                      <TableCell>
                        {tenant.planCode ?? '—'}
                        {tenant.subscriptionStatus === 'TRIALING' && tenant.trialEndsAt ? (
                          <p className="text-xs text-muted-foreground">trial ends {dateOnly.format(new Date(tenant.trialEndsAt))}</p>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatUsd(tenant.mrrUsdCents)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {tenant.seats} / {tenant.users}
                      </TableCell>
                      <TableCell className="text-right">
                        <Badge variant={healthVariant(tenant.healthScore)}>{tenant.healthScore ?? '—'}</Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {tenant.lastActiveAt ? dateOnly.format(new Date(tenant.lastActiveAt)) : 'Never'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">{dateOnly.format(new Date(tenant.createdAt))}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {data.meta.pageCount > 1 ? (
              <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
                <span>
                  Page {data.meta.page} of {data.meta.pageCount} · {data.meta.total} workspaces
                </span>
                <Button size="sm" variant="outline" disabled={!data.meta.hasPrevious} onClick={() => setPage(page - 1)}>
                  Previous
                </Button>
                <Button size="sm" variant="outline" disabled={!data.meta.hasNext} onClick={() => setPage(page + 1)}>
                  Next
                </Button>
              </div>
            ) : null}
          </>
        )}
      </QueryState>
    </div>
  );
}
