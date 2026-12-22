import { Injectable } from '@nestjs/common';
import type { BillingCurrency, PaymentProviderId } from '@talentflow/types';

import { ValidationError } from '@/common/errors/domain-errors';

import { FakePaymentProvider } from './fake.provider';
import type { PaymentProvider } from './payment-provider';
import { RazorpayProvider } from './razorpay.provider';
import { StripeProvider } from './stripe.provider';

/** Prisma's `PaymentProvider` enum ↔ provider ids. */
export const PROVIDER_ENUM = { razorpay: 'RAZORPAY', stripe: 'STRIPE', fake: 'FAKE' } as const;
export type ProviderEnum = (typeof PROVIDER_ENUM)[PaymentProviderId] | 'MANUAL';

export function providerIdOf(value: string | null | undefined): PaymentProviderId | null {
  switch (value) {
    case 'RAZORPAY':
      return 'razorpay';
    case 'STRIPE':
      return 'stripe';
    case 'FAKE':
      return 'fake';
    default:
      return null;
  }
}

/**
 * Picks the provider for a payment (docs/PHASE-5-PLAN.md §3.1):
 * INR → Razorpay, everything else → Stripe, each switchable by env. The fake
 * provider stands in for both outside production, after the real ones.
 */
@Injectable()
export class PaymentProviderRegistry {
  private readonly all: Record<PaymentProviderId, PaymentProvider>;

  constructor(razorpay: RazorpayProvider, stripe: StripeProvider, fake: FakePaymentProvider) {
    this.all = { razorpay, stripe, fake };
  }

  get(id: PaymentProviderId): PaymentProvider {
    return this.all[id];
  }

  /** Enabled providers for a currency, in preference order. */
  candidates(currency: BillingCurrency): PaymentProviderId[] {
    const order: PaymentProviderId[] = currency === 'INR' ? ['razorpay', 'stripe', 'fake'] : ['stripe', 'fake'];
    return order.filter((id) => this.all[id].isEnabled() && this.all[id].supports(currency));
  }

  forCurrency(currency: BillingCurrency): PaymentProvider {
    const [first] = this.candidates(currency);
    if (!first) {
      throw new ValidationError(`Online payment in ${currency} is not available yet. Contact us to be invoiced instead.`);
    }
    return this.all[first];
  }

  /** The provider a webhook path names, when it is switched on. */
  forWebhook(id: string): PaymentProvider | null {
    if (id !== 'razorpay' && id !== 'stripe' && id !== 'fake') return null;
    const provider = this.all[id];
    return provider.isEnabled() ? provider : null;
  }
}
