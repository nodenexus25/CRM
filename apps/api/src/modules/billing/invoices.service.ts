import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GST_STATE_CODES, type InvoiceItem } from '@talentflow/types';
import type { Prisma } from '@prisma/client';

import { NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PdfRendererService } from '@/infra/pdf/pdf-renderer.service';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { StorageService } from '@/infra/storage/storage.service';

import { financialYearOf, formatInvoiceNumber, invoiceFromGross, type SellerTaxConfig, type TaxType } from './gst';
import { renderInvoiceHtml } from './invoice-document';

export interface IssueInvoiceInput {
  tenantId: string;
  subscriptionId: string | null;
  provider: 'STRIPE' | 'RAZORPAY' | 'FAKE' | 'MANUAL';
  paymentId: string;
  providerInvoiceId: string | null;
  /** What the provider collected (net + GST). */
  amountMinor: number;
  currency: string;
  description: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  paidAt: Date;
}

type Tx = Prisma.TransactionClient;

/**
 * GST tax invoices for every payment (docs/PHASE-5-PLAN.md §3.4).
 *
 * `issueInTransaction` runs inside the webhook's transaction: the number is
 * taken from `invoice_number_sequences` with a row-locking upsert and the
 * invoice row is written in the same transaction, so a rolled-back payment
 * never burns a number (gap-free), and `(provider, providerPaymentId)` is
 * unique, so a re-delivered webhook never invoices twice.
 *
 * The PDF is rendered on first download and kept in storage.
 */
@Injectable()
export class InvoicesService {
  private readonly logger = new Logger(InvoicesService.name);
  private readonly seller: SellerTaxConfig;

  constructor(
    private readonly prisma: PrismaService,
    private readonly pdf: PdfRendererService,
    private readonly storage: StorageService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.seller = config.get('billing', { infer: true }).seller;
  }

  get sellerConfig(): SellerTaxConfig {
    return this.seller;
  }

  /** Returns the invoice id; an existing one when this payment was already invoiced. */
  async issueInTransaction(tx: Tx, input: IssueInvoiceInput): Promise<{ id: string; created: boolean }> {
    const existing = await tx.invoice.findFirst({
      where: { provider: input.provider, providerPaymentId: input.paymentId },
      select: { id: true },
    });
    if (existing) return { id: existing.id, created: false };

    const [details, tenant] = await Promise.all([
      tx.billingDetails.findFirst(),
      tx.tenant.findUnique({ where: { id: input.tenantId }, select: { name: true } }),
    ]);
    const country = details?.country ?? (input.currency === 'INR' ? 'IN' : 'US');
    const tax = invoiceFromGross(
      this.seller,
      { country, stateCode: details?.stateCode ?? null },
      input.currency,
      input.amountMinor,
      input.description,
    );
    const financialYear = financialYearOf(input.paidAt);
    const [row] = await tx.$queryRaw<{ sequence: number }[]>`
      INSERT INTO invoice_number_sequences ("financialYear", prefix, next, "updatedAt")
      VALUES (${financialYear}, ${this.seller.invoicePrefix}, 2, now())
      ON CONFLICT ("financialYear") DO UPDATE SET next = invoice_number_sequences.next + 1, "updatedAt" = now()
      RETURNING next - 1 AS sequence`;
    const sequence = Number(row?.sequence);
    const number = formatInvoiceNumber(this.seller.invoicePrefix, financialYear, sequence);

    const created = await tx.invoice.create({
      data: {
        tenantId: input.tenantId,
        subscriptionId: input.subscriptionId,
        number,
        status: 'PAID',
        provider: input.provider,
        currency: input.currency,
        subtotalCents: tax.subtotalMinor,
        taxCents: tax.taxMinor,
        totalCents: tax.totalMinor,
        lineItems: tax.lines.map((line) => ({
          description: line.description,
          quantity: line.quantity,
          unitAmountCents: line.unitAmountMinor,
          amountCents: line.amountMinor,
          cgstCents: line.cgstMinor,
          sgstCents: line.sgstMinor,
          igstCents: line.igstMinor,
        })),
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        issuedAt: input.paidAt,
        paidAt: input.paidAt,
        providerInvoiceId: input.providerInvoiceId,
        providerPaymentId: input.paymentId,
        financialYear,
        sequence,
        taxType: tax.taxType,
        cgstCents: tax.cgstMinor,
        sgstCents: tax.sgstMinor,
        igstCents: tax.igstMinor,
        sacCode: this.seller.sacCode,
        placeOfSupply: tax.placeOfSupply,
        lutReference: tax.taxType === 'EXPORT_LUT' ? this.seller.lutReference : null,
        sellerGstin: this.seller.gstin,
        buyerName: details?.legalName ?? tenant?.name ?? null,
        buyerGstin: details?.gstin || null,
        buyerAddress: details
          ? {
              line1: details.addressLine1,
              line2: details.addressLine2,
              city: details.city,
              state: details.state,
              stateCode: details.stateCode,
              postalCode: details.postalCode,
              country: details.country,
            }
          : undefined,
      },
      select: { id: true },
    });
    return { id: created.id, created: true };
  }

  async list(): Promise<InvoiceItem[]> {
    const rows = await this.prisma.client.invoice.findMany({
      where: { deletedAt: null, status: { in: ['PAID', 'OPEN', 'VOID'] } },
      orderBy: { issuedAt: 'desc' },
      take: 100,
    });
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      status: row.status,
      currency: row.currency,
      subtotalMinor: row.subtotalCents,
      taxMinor: row.taxCents,
      totalMinor: row.totalCents,
      taxType: row.taxType as TaxType,
      issuedAt: row.issuedAt.toISOString(),
      paidAt: row.paidAt?.toISOString() ?? null,
      periodStart: row.periodStart?.toISOString() ?? null,
      periodEnd: row.periodEnd?.toISOString() ?? null,
      hasPdf: true,
    }));
  }

  /** A short-lived link to the PDF, rendering it the first time. */
  async downloadUrl(invoiceId: string): Promise<{ url: string; fileName: string }> {
    const invoice = await this.prisma.client.invoice.findFirst({ where: { id: invoiceId, deletedAt: null } });
    if (!invoice) throw new NotFoundError('Invoice', invoiceId);
    const fileName = `${invoice.number.replace(/\//g, '-')}.pdf`;
    let key = invoice.pdfKey;
    if (!key) {
      const tenant = await this.prisma.client.tenant.findUnique({ where: { id: invoice.tenantId }, select: { name: true } });
      const address = (invoice.buyerAddress ?? {}) as Record<string, string | null>;
      const lines = (invoice.lineItems as { description: string; quantity: number; unitAmountCents: number; amountCents: number }[]).map(
        (line) => ({ description: line.description, quantity: line.quantity, unitAmountMinor: line.unitAmountCents, amountMinor: line.amountCents }),
      );
      const html = renderInvoiceHtml(this.seller, {
        number: invoice.number,
        issuedAt: invoice.issuedAt,
        paidAt: invoice.paidAt,
        currency: invoice.currency,
        taxType: invoice.taxType as TaxType,
        placeOfSupply: invoice.placeOfSupply,
        sacCode: invoice.sacCode,
        lutReference: invoice.lutReference,
        periodStart: invoice.periodStart,
        periodEnd: invoice.periodEnd,
        lines,
        subtotalMinor: invoice.subtotalCents,
        cgstMinor: invoice.cgstCents,
        sgstMinor: invoice.sgstCents,
        igstMinor: invoice.igstCents,
        totalMinor: invoice.totalCents,
        notes: noteFor(invoice.taxType as TaxType, invoice.lutReference),
        buyer: {
          name: invoice.buyerName ?? tenant?.name ?? 'Customer',
          gstin: invoice.buyerGstin,
          address: [
            address.line1,
            address.line2,
            [address.city, address.postalCode].filter(Boolean).join(' '),
            address.stateCode ? `${GST_STATE_CODES[address.stateCode] ?? address.state ?? ''} (${address.stateCode})` : address.state,
            address.country,
          ].filter((line): line is string => Boolean(line)),
        },
        workspaceName: tenant?.name ?? '',
      });
      const pdf = await this.pdf.render(html, { format: 'A4' });
      key = this.storage.buildKey('invoices', invoice.tenantId, fileName);
      await this.storage.upload({ key, body: pdf, contentType: 'application/pdf' });
      await this.prisma.client.invoice.update({ where: { id: invoice.id }, data: { pdfKey: key } });
      this.logger.log(`Rendered invoice ${invoice.number}`);
    }
    return { url: await this.storage.getSignedUrl(key), fileName };
  }

  /** For suites and the super admin console: the invoice rows of one workspace. */
  async forTenant(tenantId: string) {
    return requestContext.runInTenant(tenantId, () => this.prisma.client.invoice.findMany({ orderBy: { issuedAt: 'asc' } }));
  }
}

function noteFor(taxType: TaxType, lutReference: string | null): string[] {
  if (taxType === 'EXPORT_LUT') {
    return [
      `Export of services: supply meant for export under Letter of Undertaking${lutReference ? ` ${lutReference}` : ''} without payment of integrated tax (zero-rated).`,
    ];
  }
  if (taxType === 'NONE') return ['No GST charged.'];
  return [];
}
