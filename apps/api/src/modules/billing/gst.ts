/**
 * India GST on TalentFlow's own invoices (Phase 5 / Module 2).
 *
 * Config-driven: the seller's state, GSTIN, SAC code and LUT reference come
 * from `BILLING_SELLER_*`. All amounts are integer minor units (paise / cents).
 * Tax is computed per line and rounded half-up to the minor unit, then the
 * totals are re-summed from the rounded lines, so lines always add up to the total.
 *
 * | Buyer                              | Tax                            |
 * |------------------------------------|--------------------------------|
 * | India, same state as the seller    | CGST 9 % + SGST 9 %            |
 * | India, another state               | IGST 18 %                      |
 * | Outside India (export of services) | 0 %, "zero-rated under LUT"    |
 *
 * THIS IS NOT TAX ADVICE. Confirm the SAC code, rates and LUT with a chartered
 * accountant before issuing invoices (docs/LAUNCH-CHECKLIST.md §Tax).
 */

export type TaxType = 'CGST_SGST' | 'IGST' | 'EXPORT_LUT' | 'NONE';

export interface SellerTaxConfig {
  legalName: string;
  address: string;
  gstin: string | null;
  /** Two-digit GST state code of the seller's registration. */
  stateCode: string;
  sacCode: string;
  lutReference: string | null;
  /** Percent, e.g. 18. */
  gstRate: number;
  invoicePrefix: string;
}

export interface BuyerTaxInfo {
  country: string;
  stateCode: string | null;
}

export interface TaxLineInput {
  description: string;
  quantity: number;
  unitAmountMinor: number;
}

export interface TaxLine extends TaxLineInput {
  amountMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
}

export interface TaxResult {
  taxType: TaxType;
  placeOfSupply: string | null;
  lines: TaxLine[];
  subtotalMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  taxMinor: number;
  totalMinor: number;
  /** Printed on the invoice (e.g. the LUT declaration). */
  notes: string[];
}

/** Half-up rounding of `amount × rate / 100` without floating-point drift. */
export function percentOf(amountMinor: number, ratePercent: number): number {
  // Work in hundredths of a percent so 9 % and 18 % stay integers.
  const basisPoints = Math.round(ratePercent * 100);
  const numerator = amountMinor * basisPoints;
  const quotient = Math.floor(numerator / 10_000);
  const remainder = numerator - quotient * 10_000;
  return remainder * 2 >= 10_000 ? quotient + 1 : quotient;
}

export function taxTypeFor(seller: SellerTaxConfig, buyer: BuyerTaxInfo, currency: string): TaxType {
  // USD sales through Stripe to non-Indian buyers are exports as well.
  if (buyer.country !== 'IN') return seller.gstin ? 'EXPORT_LUT' : 'NONE';
  if (!seller.gstin) return 'NONE';
  if (currency !== 'INR') return 'IGST';
  return buyer.stateCode === seller.stateCode ? 'CGST_SGST' : 'IGST';
}

export function computeTax(seller: SellerTaxConfig, buyer: BuyerTaxInfo, currency: string, input: TaxLineInput[]): TaxResult {
  const taxType = taxTypeFor(seller, buyer, currency);
  const half = seller.gstRate / 2;
  const lines = input.map((line): TaxLine => {
    const amountMinor = line.quantity * line.unitAmountMinor;
    if (taxType === 'CGST_SGST') {
      return { ...line, amountMinor, cgstMinor: percentOf(amountMinor, half), sgstMinor: percentOf(amountMinor, half), igstMinor: 0 };
    }
    if (taxType === 'IGST') {
      return { ...line, amountMinor, cgstMinor: 0, sgstMinor: 0, igstMinor: percentOf(amountMinor, seller.gstRate) };
    }
    return { ...line, amountMinor, cgstMinor: 0, sgstMinor: 0, igstMinor: 0 };
  });
  const sum = (pick: (line: TaxLine) => number) => lines.reduce((total, line) => total + pick(line), 0);
  const subtotalMinor = sum((line) => line.amountMinor);
  const cgstMinor = sum((line) => line.cgstMinor);
  const sgstMinor = sum((line) => line.sgstMinor);
  const igstMinor = sum((line) => line.igstMinor);
  const taxMinor = cgstMinor + sgstMinor + igstMinor;
  const notes: string[] = [];
  if (taxType === 'EXPORT_LUT') {
    notes.push(
      `Export of services: supply meant for export under Letter of Undertaking${seller.lutReference ? ` ${seller.lutReference}` : ''} without payment of integrated tax (zero-rated).`,
    );
  }
  if (taxType === 'NONE') notes.push('No GST charged.');
  return {
    taxType,
    placeOfSupply: buyer.country === 'IN' ? buyer.stateCode : null,
    lines,
    subtotalMinor,
    cgstMinor,
    sgstMinor,
    igstMinor,
    taxMinor,
    totalMinor: subtotalMinor + taxMinor,
    notes,
  };
}

/** Indian financial year (April–March) of an instant, e.g. `2026-27`, in IST. */
export function financialYearOf(at: Date): string {
  // IST is UTC+05:30; a payment at 23:00 UTC on 31 March is already April in India.
  const ist = new Date(at.getTime() + 330 * 60_000);
  const year = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * `TF/26-27/000123`. GST rule 46 allows at most 16 characters, unique per
 * financial year, so the year is printed short (`2026-27` → `26-27`).
 */
export function formatInvoiceNumber(prefix: string, financialYear: string, sequence: number): string {
  const number = `${prefix}/${financialYear.slice(2)}/${String(sequence).padStart(6, '0')}`;
  if (number.length > 16) throw new Error(`Invoice number ${number} exceeds 16 characters; shorten BILLING_INVOICE_PREFIX`);
  return number;
}

/** Tax rate that applies to a tax type, in percent. */
export function rateFor(seller: SellerTaxConfig, taxType: TaxType): number {
  return taxType === 'CGST_SGST' || taxType === 'IGST' ? seller.gstRate : 0;
}

/** Net price plus the GST that applies: what the provider must charge. */
export function grossOf(netMinor: number, ratePercent: number): number {
  return netMinor + percentOf(netMinor, ratePercent);
}

/**
 * The tax invoice for an amount the provider has already collected.
 *
 * Providers charge the gross (net + GST), and after prorations, coupons or a
 * provider-side price the gross is what is true. So the invoice works
 * backwards from it: net = gross × 100 / (100 + rate), rounded half-up, and
 * tax = gross − net, so the invoice total always equals the payment. CGST and
 * SGST split the tax, the odd paisa going to SGST.
 */
export function invoiceFromGross(
  seller: SellerTaxConfig,
  buyer: BuyerTaxInfo,
  currency: string,
  grossMinor: number,
  description: string,
): TaxResult {
  const taxType = taxTypeFor(seller, buyer, currency);
  const rate = rateFor(seller, taxType);
  const basisPoints = Math.round(rate * 100);
  // net = gross × 10000 / (10000 + bp), half-up
  const denominator = 10_000 + basisPoints;
  const numerator = grossMinor * 10_000;
  const quotient = Math.floor(numerator / denominator);
  const netMinor = (numerator - quotient * denominator) * 2 >= denominator ? quotient + 1 : quotient;
  const taxMinor = grossMinor - netMinor;
  const cgstMinor = taxType === 'CGST_SGST' ? Math.floor(taxMinor / 2) : 0;
  const sgstMinor = taxType === 'CGST_SGST' ? taxMinor - cgstMinor : 0;
  const igstMinor = taxType === 'IGST' ? taxMinor : 0;
  const notes: string[] = [];
  if (taxType === 'EXPORT_LUT') {
    notes.push(
      `Export of services: supply meant for export under Letter of Undertaking${seller.lutReference ? ` ${seller.lutReference}` : ''} without payment of integrated tax (zero-rated).`,
    );
  }
  if (taxType === 'NONE') notes.push('No GST charged.');
  return {
    taxType,
    placeOfSupply: buyer.country === 'IN' ? buyer.stateCode : null,
    lines: [{ description, quantity: 1, unitAmountMinor: netMinor, amountMinor: netMinor, cgstMinor, sgstMinor, igstMinor }],
    subtotalMinor: netMinor,
    cgstMinor,
    sgstMinor,
    igstMinor,
    taxMinor,
    totalMinor: grossMinor,
    notes,
  };
}
