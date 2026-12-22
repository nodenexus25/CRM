import type { BillingCurrency } from '@talentflow/types';

/** Minor units (paise / cents) → "₹1,999" / "$29" (no decimals when whole). */
export function formatMoney(minor: number, currency: BillingCurrency | string): string {
  const major = minor / 100;
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: Number.isInteger(major) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(major);
}

export function formatLimit(value: number | null, unit = ''): string {
  if (value === null) return 'Unlimited';
  return `${value.toLocaleString('en-US')}${unit ? ` ${unit}` : ''}`;
}

export function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
