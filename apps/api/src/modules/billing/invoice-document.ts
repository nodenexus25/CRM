import { GST_STATE_CODES } from '@talentflow/types';

import { escapeHtml } from '@/infra/pdf/pdf-renderer.service';

import type { SellerTaxConfig, TaxType } from './gst';

export interface InvoiceDocumentInput {
  number: string;
  issuedAt: Date;
  paidAt: Date | null;
  currency: string;
  taxType: TaxType;
  placeOfSupply: string | null;
  sacCode: string | null;
  lutReference: string | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  lines: { description: string; quantity: number; unitAmountMinor: number; amountMinor: number }[];
  subtotalMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  totalMinor: number;
  notes: string[];
  buyer: { name: string; gstin: string | null; address: string[] };
  workspaceName: string;
}

const money = (minor: number, currency: string) =>
  new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency }).format(minor / 100);

const day = (value: Date | null) =>
  value ? new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(value) : '—';

/**
 * A GST tax invoice (rule 46 fields: supplier name/address/GSTIN, serial
 * number, date, recipient name/address/GSTIN, SAC, taxable value, rate and
 * amount per tax, place of supply, total) as self-contained HTML for the
 * Chromium renderer (no scripts, no network).
 */
export function renderInvoiceHtml(seller: SellerTaxConfig, invoice: InvoiceDocumentInput): string {
  const e = escapeHtml;
  const half = seller.gstRate / 2;
  const title = invoice.taxType === 'NONE' ? 'Invoice' : 'Tax invoice';
  const place = invoice.placeOfSupply ? `${GST_STATE_CODES[invoice.placeOfSupply] ?? ''} (${invoice.placeOfSupply})` : 'Outside India';
  const taxRows: string[] = [];
  if (invoice.taxType === 'CGST_SGST') {
    taxRows.push(`<tr><td>CGST @ ${half}%</td><td class="num">${money(invoice.cgstMinor, invoice.currency)}</td></tr>`);
    taxRows.push(`<tr><td>SGST @ ${half}%</td><td class="num">${money(invoice.sgstMinor, invoice.currency)}</td></tr>`);
  } else if (invoice.taxType === 'IGST') {
    taxRows.push(`<tr><td>IGST @ ${seller.gstRate}%</td><td class="num">${money(invoice.igstMinor, invoice.currency)}</td></tr>`);
  } else if (invoice.taxType === 'EXPORT_LUT') {
    taxRows.push(`<tr><td>IGST @ 0% (zero-rated export)</td><td class="num">${money(0, invoice.currency)}</td></tr>`);
  }

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${e(title)} ${e(invoice.number)}</title>
<style>
  body { font-family: -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #111827; font-size: 12px; margin: 32px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .muted { color: #6b7280; }
  .grid { display: flex; justify-content: space-between; gap: 24px; margin: 24px 0; }
  .grid > div { flex: 1; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #6b7280; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .totals { width: 50%; margin-left: auto; margin-top: 12px; }
  .totals tr:last-child td { font-weight: 700; font-size: 14px; border-bottom: 0; }
  .notes { margin-top: 24px; font-size: 11px; color: #374151; }
</style></head>
<body>
  <h1>${e(title)}</h1>
  <div class="muted">No. <strong>${e(invoice.number)}</strong> · Issued ${day(invoice.issuedAt)}${invoice.paidAt ? ` · Paid ${day(invoice.paidAt)}` : ''}</div>
  <div class="grid">
    <div>
      <div class="muted">From</div>
      <strong>${e(seller.legalName)}</strong><br>
      ${e(seller.address).replace(/\n/g, '<br>')}<br>
      ${seller.gstin ? `GSTIN ${e(seller.gstin)}<br>` : ''}
    </div>
    <div>
      <div class="muted">Bill to</div>
      <strong>${e(invoice.buyer.name)}</strong><br>
      ${invoice.buyer.address.map((line) => e(line)).join('<br>')}
      ${invoice.buyer.gstin ? `<br>GSTIN ${e(invoice.buyer.gstin)}` : ''}
    </div>
    <div>
      <div class="muted">Details</div>
      Place of supply: ${e(place)}<br>
      ${invoice.sacCode ? `SAC ${e(invoice.sacCode)}<br>` : ''}
      Workspace: ${e(invoice.workspaceName)}<br>
      ${invoice.periodStart ? `Period: ${day(invoice.periodStart)} – ${day(invoice.periodEnd)}` : ''}
    </div>
  </div>
  <table>
    <thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Taxable value</th></tr></thead>
    <tbody>
      ${invoice.lines
        .map(
          (line) =>
            `<tr><td>${e(line.description)}</td><td class="num">${line.quantity}</td><td class="num">${money(line.unitAmountMinor, invoice.currency)}</td><td class="num">${money(line.amountMinor, invoice.currency)}</td></tr>`,
        )
        .join('')}
    </tbody>
  </table>
  <table class="totals">
    <tr><td>Taxable value</td><td class="num">${money(invoice.subtotalMinor, invoice.currency)}</td></tr>
    ${taxRows.join('')}
    <tr><td>Total</td><td class="num">${money(invoice.totalMinor, invoice.currency)}</td></tr>
  </table>
  <div class="notes">
    ${invoice.notes.map((note) => `<p>${e(note)}</p>`).join('')}
    <p class="muted">This is a computer-generated invoice and needs no signature.</p>
  </div>
</body></html>`;
}
