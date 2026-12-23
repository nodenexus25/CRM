'use client';

import { FEATURE_KEYS, FEATURES, LIMIT_KEYS, LIMITS, type BillingCurrency, type LimitKey, type PlanCatalogResponse, type PublicPlan } from '@talentflow/types';
import { Check, Minus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { cn } from '@/lib/cn';
import { money, monthly, priceFor } from '@/lib/plans';
import { site } from '@/lib/site';

import { LinkButton } from './button';

/** Limits shown on the cards; the full list is in the table below. */
const CARD_LIMITS: LimitKey[] = ['seats', 'activeJobs', 'candidates', 'aiParsesPerMonth', 'storageGb'];
/** Phase-6 entitlements are listed in the catalogue but not offered yet. */
const SHOWN_LIMITS = LIMIT_KEYS.filter((key) => !LIMITS[key].phase);
const SHOWN_FEATURES = FEATURE_KEYS.filter((key) => !FEATURES[key].phase);

/** Middle plan of three is the one most agencies pick. */
const HIGHLIGHT = 'GROWTH';

function limitText(value: number | null, key: LimitKey): string {
  if (value === null) return 'Unlimited';
  if (value === 0) return '—';
  return `${value.toLocaleString('en-IN')}${key === 'storageGb' ? ' GB' : ''}`;
}

function guessCurrency(): BillingCurrency {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone === 'Asia/Kolkata' || zone === 'Asia/Calcutta' ? 'INR' : 'USD';
  } catch {
    return 'INR';
  }
}

export function PricingTable({ initial }: { initial: PlanCatalogResponse }) {
  const [catalog, setCatalog] = useState(initial);
  const [currency, setCurrency] = useState<BillingCurrency>('INR');
  const [interval, setInterval] = useState<'month' | 'year'>('month');
  const [seats, setSeats] = useState(5);

  // Live prices: the build-time catalogue is replaced by the API's when it answers,
  // so a price change shows up without a rebuild of the site.
  useEffect(() => {
    setCurrency(guessCurrency());
    const controller = new AbortController();
    fetch(`${site.apiUrl}/plans`, { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<{ data: PlanCatalogResponse }>) : null))
      .then((body) => {
        if (body?.data?.plans?.length) setCatalog(body.data);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const plans = catalog.plans;
  const discountPercent = Math.round(catalog.annualDiscount * 100);

  return (
    <div>
      <div className="flex flex-col items-center justify-center gap-3 sm:flex-row">
        <Toggle
          label="Billing period"
          value={interval}
          onChange={setInterval}
          options={[
            { value: 'month', label: 'Monthly' },
            { value: 'year', label: `Yearly · save ${discountPercent}%` },
          ]}
        />
        <Toggle
          label="Currency"
          value={currency}
          onChange={setCurrency}
          options={[
            { value: 'INR', label: '₹ INR' },
            { value: 'USD', label: '$ USD' },
          ]}
        />
      </div>

      <div className={cn('mt-10 grid gap-6', plans.length >= 3 ? 'lg:grid-cols-3' : 'md:grid-cols-2')} data-testid="plan-cards">
        {plans.map((plan) => (
          <PlanCard key={plan.code} plan={plan} currency={currency} interval={interval} highlighted={plan.code === HIGHLIGHT} />
        ))}
      </div>

      <div className="mt-6 rounded-xl border border-dashed border-border p-6 text-center">
        <p className="font-semibold">Enterprise</p>
        <p className="mt-1 text-sm text-muted-foreground">
          More than 100 recruiters, single sign-on, custom limits, a security review or a named success manager.
        </p>
        <LinkButton href="/contact/" variant="outline" size="sm" className="mt-4">
          Talk to sales
        </LinkButton>
      </div>

      <SeatCalculator plans={plans} currency={currency} interval={interval} seats={seats} onSeats={setSeats} />

      <section aria-labelledby="compare-plans" className="mt-20">
        <h2 id="compare-plans" className="text-2xl font-semibold tracking-tight">
          Compare plans
        </h2>
        <div className="mt-6 overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">Limits and features per plan</caption>
            <thead className="bg-muted/60">
              <tr>
                <th scope="col" className="px-4 py-3 text-left font-medium">
                  &nbsp;
                </th>
                {plans.map((plan) => (
                  <th key={plan.code} scope="col" className="px-4 py-3 text-left font-semibold">
                    {plan.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {SHOWN_LIMITS.map((key) => (
                <tr key={key} className="border-t border-border">
                  <th scope="row" className="px-4 py-3 text-left font-normal">
                    {LIMITS[key].label}
                    <span className="block text-xs text-muted-foreground">{LIMITS[key].description}</span>
                  </th>
                  {plans.map((plan) => (
                    <td key={plan.code} className="px-4 py-3 tabular-nums">
                      {limitText(plan.limits[key], key)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="border-t border-border">
                <th scope="row" className="px-4 py-3 text-left font-normal">
                  Audit log history
                </th>
                {plans.map((plan) => (
                  <td key={plan.code} className="px-4 py-3">
                    {plan.auditRetentionDays} days
                  </td>
                ))}
              </tr>
              {SHOWN_FEATURES.map((key) => (
                <tr key={key} className="border-t border-border">
                  <th scope="row" className="px-4 py-3 text-left font-normal">
                    {FEATURES[key].label}
                    <span className="block text-xs text-muted-foreground">{FEATURES[key].description}</span>
                  </th>
                  {plans.map((plan) => (
                    <td key={plan.code} className="px-4 py-3">
                      {plan.features[key] ? (
                        <Check className="size-4 text-success" aria-label="Included" />
                      ) : (
                        <Minus className="size-4 text-muted-foreground" aria-label="Not included" />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {catalog.addOns.length ? (
        <section aria-labelledby="add-ons" className="mt-16">
          <h2 id="add-ons" className="text-2xl font-semibold tracking-tight">
            Add-ons
          </h2>
          <p className="mt-2 text-muted-foreground">Need more of one thing without changing plan? Top up from Billing in the app.</p>
          <ul className="mt-6 grid gap-4 sm:grid-cols-3">
            {catalog.addOns.map((addOn) => {
              const price = addOn.prices.find((entry) => entry.currency === currency);
              return (
                <li key={addOn.code} className="rounded-xl border border-border bg-card p-5">
                  <p className="font-medium">{addOn.name}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {price ? money(price.amountMinor, currency) : '—'} {addOn.term === 'month' ? 'for the month' : 'a month'}
                  </p>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <p className="mt-10 text-center text-xs text-muted-foreground">
        Prices exclude taxes. INR invoices add 18% GST (CGST + SGST within your state, IGST otherwise). Prices shown are per{' '}
        {interval === 'month' ? 'month' : 'month, billed yearly'}.
      </p>
    </div>
  );
}

function PlanCard({ plan, currency, interval, highlighted }: { plan: PublicPlan; currency: BillingCurrency; interval: 'month' | 'year'; highlighted: boolean }) {
  const price = priceFor(plan, currency, interval);
  const perMonth = price ? monthly(price) : null;
  return (
    <div
      data-testid={`plan-${plan.code}`}
      className={cn('flex flex-col rounded-2xl border bg-card p-6 shadow-card', highlighted ? 'border-primary ring-1 ring-primary' : 'border-border')}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">{plan.name}</h3>
        {highlighted ? <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">Most popular</span> : null}
      </div>
      {plan.description ? <p className="mt-2 min-h-10 text-sm text-muted-foreground">{plan.description}</p> : null}
      <p className="mt-6">
        <span className="text-4xl font-semibold tracking-tight tabular-nums" data-testid={`price-${plan.code}`}>
          {perMonth ? money(perMonth.base, currency) : '—'}
        </span>
        <span className="text-sm text-muted-foreground"> / month</span>
      </p>
      {price && perMonth ? (
        <p className="mt-1 text-sm text-muted-foreground">
          {price.includedSeats} seats included, then {money(perMonth.seat, currency)} per seat
          {interval === 'year' ? `. Billed ${money(price.baseMinor, currency)} a year.` : '.'}
        </p>
      ) : null}
      <LinkButton href={`${site.appUrl}/signup`} variant={highlighted ? 'primary' : 'outline'} className="mt-6 w-full">
        Start {plan.trialDays}-day trial
      </LinkButton>
      <ul className="mt-6 space-y-2.5 text-sm">
        {CARD_LIMITS.map((key) => (
          <li key={key} className="flex items-start gap-2">
            <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
            <span>
              <span className="font-medium tabular-nums">{limitText(plan.limits[key], key)}</span>{' '}
              {key === 'seats' ? 'users max' : LIMITS[key].label.toLowerCase()}
            </span>
          </li>
        ))}
        {SHOWN_FEATURES.filter((key) => plan.features[key]).map((key) => (
          <li key={key} className="flex items-start gap-2">
            <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
            <span>{FEATURES[key].label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SeatCalculator({
  plans,
  currency,
  interval,
  seats,
  onSeats,
}: {
  plans: PublicPlan[];
  currency: BillingCurrency;
  interval: 'month' | 'year';
  seats: number;
  onSeats: (seats: number) => void;
}) {
  const rows = useMemo(
    () =>
      plans.map((plan) => {
        const price = priceFor(plan, currency, interval);
        const max = plan.limits.seats;
        if (!price) return { plan, total: null as number | null, fits: false };
        const total = price.baseMinor + Math.max(0, seats - price.includedSeats) * price.seatMinor;
        return { plan, total: interval === 'year' ? Math.round(total / 12) : total, fits: max === null || seats <= max };
      }),
    [plans, currency, interval, seats],
  );
  return (
    <section aria-labelledby="seat-calculator" className="mt-16 rounded-2xl border border-border bg-muted/40 p-6 md:p-8">
      <h2 id="seat-calculator" className="text-xl font-semibold tracking-tight">
        What would it cost us?
      </h2>
      <label className="mt-4 flex flex-wrap items-center gap-3 text-sm">
        <span>Number of users</span>
        <input
          type="number"
          min={1}
          max={500}
          value={seats}
          onChange={(event) => onSeats(Math.min(500, Math.max(1, Number(event.target.value) || 1)))}
          className="h-9 w-24 rounded-md border border-input bg-background px-3 tabular-nums"
          data-testid="seat-input"
        />
      </label>
      <ul className="mt-5 grid gap-3 sm:grid-cols-3">
        {rows.map(({ plan, total, fits }) => (
          <li key={plan.code} className="rounded-xl border border-border bg-card p-4" data-testid={`estimate-${plan.code}`}>
            <p className="text-sm font-medium">{plan.name}</p>
            {fits && total !== null ? (
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {money(total, currency)}
                <span className="text-sm font-normal text-muted-foreground"> / month</span>
              </p>
            ) : (
              <p className="mt-1 text-sm text-muted-foreground">Up to {plan.limits.seats} users on this plan</p>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">Before GST. {interval === 'year' ? 'Yearly price shown per month.' : ''}</p>
    </section>
  );
}

function Toggle<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (value: T) => void; options: { value: T; label: string }[] }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-border bg-muted p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            'rounded-md px-3.5 py-1.5 text-sm transition-colors',
            value === option.value ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
