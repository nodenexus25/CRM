'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';

import {
  DEAL_STAGE_LABELS,
  DEAL_STAGE_PROBABILITY,
  dealStageSchema,
  type ClientContactItem,
  type ClientListItem,
  type CreateDealRequest,
  type DealListItem,
  type Paginated,
  type UserListItem,
} from '@talentflow/types';

import { Button } from '@/components/ui/button';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { applyApiError } from '@/lib/form-errors';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const NONE = '__none__';
const CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'AUD', 'CAD', 'SGD', 'AED', 'ZAR', 'NZD'] as const;

const dealFormSchema = z.object({
  name: z.string().trim().min(1, 'Give the deal a name').max(160),
  stage: dealStageSchema,
  value: z
    .string()
    .trim()
    .refine((value) => value === '' || (Number.isFinite(Number(value)) && Number(value) >= 0), 'Enter an amount'),
  currency: z.string().length(3),
  probability: z
    .string()
    .trim()
    .refine(
      (value) => value === '' || (Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 100),
      'Use a whole number from 0 to 100',
    ),
  clientId: z.string(),
  contactId: z.string(),
  ownerId: z.string(),
  expectedCloseDate: z.string(),
  source: z.string().trim().max(80),
  lostReason: z.string().trim().max(400),
  notes: z.string().trim().max(4000),
});
type DealFormValues = z.infer<typeof dealFormSchema>;

function emptyValues(currency: string, ownerId: string): DealFormValues {
  return {
    name: '',
    stage: 'LEAD',
    value: '',
    currency,
    probability: '',
    clientId: NONE,
    contactId: NONE,
    ownerId,
    expectedCloseDate: '',
    source: '',
    lostReason: '',
    notes: '',
  };
}

function fromDeal(deal: DealListItem): DealFormValues {
  return {
    name: deal.name,
    stage: deal.stage,
    value: deal.valueCents ? String(deal.valueCents / 100) : '',
    currency: deal.currency,
    probability: deal.probability === null ? '' : String(deal.probability),
    clientId: deal.client?.id ?? NONE,
    contactId: deal.contact?.id ?? NONE,
    ownerId: deal.owner?.id ?? NONE,
    expectedCloseDate: deal.expectedCloseDate ? deal.expectedCloseDate.slice(0, 10) : '',
    source: deal.source ?? '',
    lostReason: deal.lostReason ?? '',
    notes: deal.notes ?? '',
  };
}

function orNull(value: string): string | null {
  return value === NONE || value === '' ? null : value;
}

interface DealDialogProps {
  /** `null` creates a new deal. */
  deal: DealListItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DealDialog({ deal, open, onOpenChange }: DealDialogProps) {
  const queryClient = useQueryClient();
  const { user, tenant } = useSession();
  const defaultCurrency = tenant?.currency ?? 'USD';

  const form = useForm<DealFormValues>({
    resolver: zodResolver(dealFormSchema),
    defaultValues: emptyValues(defaultCurrency, user?.id ?? NONE),
  });

  useEffect(() => {
    if (!open) return;
    form.reset(deal ? fromDeal(deal) : emptyValues(defaultCurrency, user?.id ?? NONE));
  }, [open, deal, form, defaultCurrency, user?.id]);

  const clients = useQuery({
    queryKey: queryKeys.clients.list({ pageSize: 100, sortBy: 'name', sortDir: 'asc' }),
    queryFn: () =>
      api.get<Paginated<ClientListItem>>('/clients', { query: { pageSize: 100, sortBy: 'name', sortDir: 'asc' } }),
    enabled: open,
    staleTime: 60_000,
  });

  const users = useQuery({
    queryKey: queryKeys.users.list({ pageSize: 100, status: 'ACTIVE' }),
    queryFn: () => api.get<Paginated<UserListItem>>('/users', { query: { pageSize: 100, status: 'ACTIVE' } }),
    enabled: open,
    staleTime: 60_000,
  });

  const clientId = orNull(form.watch('clientId'));
  const contacts = useQuery({
    queryKey: queryKeys.clients.contacts(clientId ?? ''),
    queryFn: () => api.get<ClientContactItem[]>(`/clients/${clientId}/contacts`),
    enabled: open && clientId !== null,
    staleTime: 60_000,
  });

  const save = useMutation({
    mutationFn: (values: DealFormValues) => {
      const body = {
        name: values.name,
        stage: values.stage,
        valueCents: values.value === '' ? 0 : Math.round(Number(values.value) * 100),
        currency: values.currency,
        probability: values.probability === '' ? null : Number(values.probability),
        clientId: orNull(values.clientId),
        contactId: orNull(values.contactId),
        ownerId: orNull(values.ownerId),
        expectedCloseDate: values.expectedCloseDate ? new Date(values.expectedCloseDate) : null,
        source: values.source || null,
        lostReason: values.stage === 'LOST' ? values.lostReason || null : null,
        notes: values.notes || null,
      } satisfies CreateDealRequest;
      return deal ? api.patch<DealListItem>(`/deals/${deal.id}`, body) : api.post<DealListItem>('/deals', body);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.deals.all });
      toast.success(deal ? 'Deal updated' : 'Deal created');
      onOpenChange(false);
    },
    onError: (error: unknown) => {
      form.setError('root', { type: 'server', message: applyApiError(error, form.setError) });
    },
  });

  const stage = form.watch('stage');
  const errors = form.formState.errors;
  const currencyOptions = [...new Set([...CURRENCIES, form.watch('currency')])];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{deal ? 'Edit deal' : 'New deal'}</DialogTitle>
          <DialogDescription>
            Prospective client work. Weighted value is the value times its win probability.
          </DialogDescription>
        </DialogHeader>

        <form noValidate onSubmit={form.handleSubmit((values) => save.mutate(values))} className="space-y-4">
          {errors.root?.message ? <p className="text-xs text-destructive">{errors.root.message}</p> : null}

          <div className="space-y-1.5">
            <Label htmlFor="deal-name">Name</Label>
            <Input id="deal-name" aria-invalid={Boolean(errors.name)} {...form.register('name')} />
            {errors.name ? <p className="text-xs text-destructive">{errors.name.message}</p> : null}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="deal-client">Client</Label>
              <Select
                value={form.watch('clientId')}
                onValueChange={(value) => {
                  form.setValue('clientId', value, { shouldDirty: true });
                  form.setValue('contactId', NONE, { shouldDirty: true });
                }}
              >
                <SelectTrigger id="deal-client" aria-label="Client">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No client yet</SelectItem>
                  {(clients.data?.items ?? []).map((client) => (
                    <SelectItem key={client.id} value={client.id}>
                      {client.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="deal-contact">Contact</Label>
              <Select
                value={form.watch('contactId')}
                disabled={clientId === null}
                onValueChange={(value) => form.setValue('contactId', value, { shouldDirty: true })}
              >
                <SelectTrigger id="deal-contact" aria-label="Contact">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No contact</SelectItem>
                  {(contacts.data ?? []).map((contact) => (
                    <SelectItem key={contact.id} value={contact.id}>
                      {contact.fullName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.contactId ? <p className="text-xs text-destructive">{errors.contactId.message}</p> : null}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="deal-stage">Stage</Label>
              <Select
                value={stage}
                onValueChange={(value) =>
                  form.setValue('stage', value as DealFormValues['stage'], { shouldDirty: true })
                }
              >
                <SelectTrigger id="deal-stage" aria-label="Stage">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {dealStageSchema.options.map((option) => (
                    <SelectItem key={option} value={option}>
                      {DEAL_STAGE_LABELS[option]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="deal-value">Value</Label>
              <Input id="deal-value" type="number" min={0} step="0.01" inputMode="decimal" {...form.register('value')} />
              {errors.value ? <p className="text-xs text-destructive">{errors.value.message}</p> : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="deal-currency">Currency</Label>
              <Select
                value={form.watch('currency')}
                onValueChange={(value) => form.setValue('currency', value, { shouldDirty: true })}
              >
                <SelectTrigger id="deal-currency" aria-label="Currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {currencyOptions.map((code) => (
                    <SelectItem key={code} value={code}>
                      {code}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="deal-probability">Probability %</Label>
              <Input
                id="deal-probability"
                type="number"
                min={0}
                max={100}
                inputMode="numeric"
                placeholder={`${DEAL_STAGE_PROBABILITY[stage]} (stage)`}
                {...form.register('probability')}
              />
              {errors.probability ? (
                <p className="text-xs text-destructive">{errors.probability.message}</p>
              ) : null}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="deal-owner">Owner</Label>
              <Select
                value={form.watch('ownerId')}
                onValueChange={(value) => form.setValue('ownerId', value, { shouldDirty: true })}
              >
                <SelectTrigger id="deal-owner" aria-label="Owner">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Unassigned</SelectItem>
                  {(users.data?.items ?? []).map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.fullName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="deal-close">Expected close</Label>
              <Input id="deal-close" type="date" {...form.register('expectedCloseDate')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="deal-source">Source</Label>
              <Input id="deal-source" placeholder="Referral, inbound…" {...form.register('source')} />
            </div>
          </div>

          {stage === 'LOST' ? (
            <div className="space-y-1.5">
              <Label htmlFor="deal-lost">Lost reason</Label>
              <Input id="deal-lost" {...form.register('lostReason')} />
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="deal-notes">Notes (optional)</Label>
            <Textarea id="deal-notes" rows={3} {...form.register('notes')} />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {deal ? 'Save deal' : 'Create deal'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
