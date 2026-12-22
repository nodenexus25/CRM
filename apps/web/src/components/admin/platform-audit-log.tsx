'use client';

import { useQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import { useState } from 'react';

import type { Paginated, PlatformAuditItem } from '@talentflow/types';

import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { formatWhen, QueryState } from './console-ui';

/** What platform staff did, across every workspace (or every entry, with "All activity"). */
export function PlatformAuditLog() {
  const [scope, setScope] = useState<'staff' | 'all'>('staff');
  const [tenantId, setTenantId] = useState('');
  const [actorEmail, setActorEmail] = useState('');
  const [filters, setFilters] = useState({ tenantId: '', actorEmail: '' });
  const [page, setPage] = useState(1);
  const params = { scope, page, pageSize: 50, tenantId: filters.tenantId || undefined, actorEmail: filters.actorEmail || undefined };

  const audit = useQuery({
    queryKey: queryKeys.admin.audit(params),
    queryFn: () => api.get<Paginated<PlatformAuditItem>>('/admin/audit', { query: params }),
  });
  const data = audit.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Platform audit log"
        description="Staff actions are also written to the customer workspace's own audit log, where its admins can see them."
        breadcrumbs={[{ label: 'Platform' }, { label: 'Audit log' }]}
      />
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setFilters({ tenantId: tenantId.trim(), actorEmail: actorEmail.trim() });
          setPage(1);
        }}
      >
        <Button type="button" size="sm" variant={scope === 'staff' ? 'default' : 'outline'} aria-pressed={scope === 'staff'} onClick={() => { setScope('staff'); setPage(1); }}>
          Staff actions
        </Button>
        <Button type="button" size="sm" variant={scope === 'all' ? 'default' : 'outline'} aria-pressed={scope === 'all'} onClick={() => { setScope('all'); setPage(1); }}>
          All activity
        </Button>
        <Input className="w-56" placeholder="Workspace id" aria-label="Workspace id" value={tenantId} onChange={(event) => setTenantId(event.target.value)} />
        <Input className="w-56" placeholder="Actor email" aria-label="Actor email" value={actorEmail} onChange={(event) => setActorEmail(event.target.value)} />
        <Button type="submit" size="sm" variant="outline">
          Filter
        </Button>
      </form>
      <QueryState isPending={audit.isPending} error={audit.error}>
        {!data?.items.length ? (
          <EmptyState icon={ScrollText} title="Nothing logged" description="Try a wider filter." />
        ) : (
          <>
            <div className="rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Workspace</TableHead>
                    <TableHead>Who</TableHead>
                    <TableHead>What</TableHead>
                    <TableHead>IP</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="whitespace-nowrap text-muted-foreground">{formatWhen(row.createdAt)}</TableCell>
                      <TableCell>{row.tenant?.name ?? '—'}</TableCell>
                      <TableCell>
                        {row.actorEmail ?? 'system'} {row.isImpersonated ? <Badge variant="warning">in workspace</Badge> : null}
                      </TableCell>
                      <TableCell>
                        <Badge variant="muted" className="mr-1">
                          {row.action}
                        </Badge>
                        {row.description ?? row.entity}
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">{row.ipAddress ?? '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {data.meta.pageCount > 1 ? (
              <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
                <span>
                  Page {data.meta.page} of {data.meta.pageCount}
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
