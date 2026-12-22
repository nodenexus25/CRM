import { computeTax, financialYearOf, formatInvoiceNumber, grossOf, invoiceFromGross, percentOf, type SellerTaxConfig } from './gst';

const seller: SellerTaxConfig = {
  legalName: 'TalentFlow Technologies Pvt Ltd',
  address: 'Bengaluru, Karnataka',
  gstin: '29ABCDE1234F1Z5',
  stateCode: '29',
  sacCode: '998314',
  lutReference: 'AD290326000123A',
  gstRate: 18,
  invoicePrefix: 'TF',
};

describe('GST', () => {
  it('rounds half up to the paisa', () => {
    expect(percentOf(100, 9)).toBe(9);
    expect(percentOf(150, 9)).toBe(14); // 13.5 → 14
    expect(percentOf(149, 9)).toBe(13); // 13.41
    expect(percentOf(1_999_00, 18)).toBe(35_982);
  });

  it('charges CGST + SGST within the seller’s state', () => {
    const result = computeTax(seller, { country: 'IN', stateCode: '29' }, 'INR', [
      { description: 'Growth plan, 3 seats', quantity: 1, unitAmountMinor: 4_999_00 },
      { description: 'Extra seats', quantity: 2, unitAmountMinor: 1_299_00 },
    ]);
    expect(result.taxType).toBe('CGST_SGST');
    expect(result.subtotalMinor).toBe(4_999_00 + 2 * 1_299_00);
    expect(result.cgstMinor).toBe(result.sgstMinor);
    expect(result.igstMinor).toBe(0);
    expect(result.taxMinor).toBe(result.cgstMinor + result.sgstMinor);
    expect(result.totalMinor).toBe(result.subtotalMinor + result.taxMinor);
    // Lines add up to the totals exactly.
    expect(result.lines.reduce((sum, line) => sum + line.cgstMinor, 0)).toBe(result.cgstMinor);
    expect(result.placeOfSupply).toBe('29');
  });

  it('charges IGST to another state', () => {
    const result = computeTax(seller, { country: 'IN', stateCode: '27' }, 'INR', [
      { description: 'Starter', quantity: 1, unitAmountMinor: 1_999_00 },
    ]);
    expect(result).toMatchObject({ taxType: 'IGST', cgstMinor: 0, sgstMinor: 0, igstMinor: 35_982, totalMinor: 1_999_00 + 35_982 });
  });

  it('zero-rates exports under LUT and says so', () => {
    const result = computeTax(seller, { country: 'US', stateCode: null }, 'USD', [
      { description: 'Pro', quantity: 1, unitAmountMinor: 199_00 },
    ]);
    expect(result).toMatchObject({ taxType: 'EXPORT_LUT', taxMinor: 0, totalMinor: 199_00, placeOfSupply: null });
    expect(result.notes[0]).toMatch(/Letter of Undertaking AD290326000123A/);
  });

  it('charges no GST when the seller is not registered', () => {
    const result = computeTax({ ...seller, gstin: null }, { country: 'IN', stateCode: '29' }, 'INR', [
      { description: 'Starter', quantity: 1, unitAmountMinor: 1_000 },
    ]);
    expect(result).toMatchObject({ taxType: 'NONE', taxMinor: 0 });
  });

  it('numbers invoices per Indian financial year, in IST', () => {
    expect(financialYearOf(new Date('2026-04-01T00:00:00+05:30'))).toBe('2026-27');
    expect(financialYearOf(new Date('2026-03-31T18:29:00Z'))).toBe('2025-26');
    expect(financialYearOf(new Date('2026-03-31T18:31:00Z'))).toBe('2026-27');
    expect(formatInvoiceNumber('TF', '2026-27', 123)).toBe('TF/26-27/000123');
    expect(formatInvoiceNumber('TF', '2026-27', 123).length).toBeLessThanOrEqual(16);
    expect(() => formatInvoiceNumber('TALENT', '2026-27', 1)).toThrow(/16 characters/);
  });

  it('invoices a collected gross so the total always equals the payment', () => {
    // ₹1,999 + 18 % = ₹2,358.82 charged; the invoice must say exactly that.
    const gross = grossOf(1_999_00, 18);
    expect(gross).toBe(2_358_82);
    const intra = invoiceFromGross(seller, { country: 'IN', stateCode: '29' }, 'INR', gross, 'Starter');
    expect(intra).toMatchObject({ taxType: 'CGST_SGST', subtotalMinor: 1_999_00, taxMinor: 35_982, totalMinor: gross });
    expect(intra.cgstMinor + intra.sgstMinor).toBe(intra.taxMinor);
    expect(intra.sgstMinor - intra.cgstMinor).toBeLessThanOrEqual(1);

    // An odd prorated amount: net + tax still re-sums to the gross, to the paisa.
    for (const odd of [1, 99, 1_001, 123_457, 9_999_999]) {
      const inter = invoiceFromGross(seller, { country: 'IN', stateCode: '27' }, 'INR', odd, 'Proration');
      expect(inter.subtotalMinor + inter.igstMinor).toBe(odd);
      expect(inter.lines[0]?.amountMinor).toBe(inter.subtotalMinor);
    }

    const exported = invoiceFromGross(seller, { country: 'US', stateCode: null }, 'USD', 199_00, 'Pro');
    expect(exported).toMatchObject({ taxType: 'EXPORT_LUT', subtotalMinor: 199_00, taxMinor: 0 });
  });
});
