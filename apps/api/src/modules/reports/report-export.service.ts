import { Injectable } from '@nestjs/common';
import { Workbook } from 'exceljs';
import {
  METRIC_DIMENSION_LABELS,
  formatMetricValue,
  type MetricUnit,
  type ReportExportFormat,
} from '@talentflow/types';

import { PdfRendererService } from '@/infra/pdf/pdf-renderer.service';

/** The tabular shape every export renders: standard reports and builder results alike. */
export interface ExportTable {
  title: string;
  subtitle: string;
  /** Printed in the PDF footer and the XLSX properties. */
  workspace: string;
  currency: string;
  /** First column header. */
  dimensionLabel: string;
  columns: { label: string; unit: MetricUnit | 'text' | 'date' }[];
  rows: { label: string; values: (number | string | null)[] }[];
  totals?: (number | string | null)[] | null;
  notes?: string[];
}

export interface RenderedExport {
  buffer: Buffer;
  contentType: string;
  extension: ReportExportFormat;
}

const CONTENT_TYPES: Record<ReportExportFormat, string> = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

/**
 * Renders a report table as CSV, XLSX or PDF.
 *
 * - **Numbers stay numbers** in CSV and XLSX: money in major currency units,
 *   percentages as percentages, days to one decimal. PDF shows formatted text.
 * - **Formula injection.** Any text cell starting with `=`, `+`, `-`, `@`, tab
 *   or CR is prefixed with `'` so a spreadsheet never evaluates it. Labels come
 *   from user-entered data (client names, job titles).
 * - **PDF** HTML is fully escaped and rendered with JavaScript and network off.
 */
@Injectable()
export class ReportExportService {
  constructor(private readonly pdf: PdfRendererService) {}

  async render(table: ExportTable, format: ReportExportFormat): Promise<RenderedExport> {
    const buffer =
      format === 'csv' ? this.csv(table) : format === 'xlsx' ? await this.xlsx(table) : await this.pdfDocument(table);
    return { buffer, contentType: CONTENT_TYPES[format], extension: format };
  }

  csv(table: ExportTable): Buffer {
    const lines: string[] = [];
    lines.push([table.dimensionLabel, ...table.columns.map((column) => headerWithUnit(column, table.currency))].map(csvCell).join(','));
    for (const row of table.rows) {
      lines.push([row.label, ...row.values.map((value, index) => exportValue(value, table.columns[index]!.unit))].map(csvCell).join(','));
    }
    if (table.totals) {
      lines.push(['Total', ...table.totals.map((value, index) => exportValue(value, table.columns[index]!.unit))].map(csvCell).join(','));
    }
    // BOM so Excel opens UTF-8 names correctly.
    return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
  }

  async xlsx(table: ExportTable): Promise<Buffer> {
    const workbook = new Workbook();
    workbook.creator = table.workspace;
    workbook.created = new Date();
    const sheet = workbook.addWorksheet(sheetName(table.title));

    sheet.addRow([safeText(table.title)]).font = { bold: true, size: 14 };
    sheet.addRow([safeText(table.subtitle)]).font = { color: { argb: 'FF666666' } };
    for (const note of table.notes ?? []) sheet.addRow([safeText(note)]).font = { italic: true, color: { argb: 'FF666666' } };
    sheet.addRow([]);

    const header = sheet.addRow([table.dimensionLabel, ...table.columns.map((column) => headerWithUnit(column, table.currency))]);
    header.font = { bold: true };
    header.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      cell.border = { bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } } };
    });
    sheet.views = [{ state: 'frozen', ySplit: header.number, xSplit: 1 }];

    const write = (label: string, values: (number | string | null)[], bold = false) => {
      const row = sheet.addRow([safeText(label), ...values.map((value, index) => xlsxValue(value, table.columns[index]!.unit))]);
      if (bold) row.font = { bold: true };
      table.columns.forEach((column, index) => {
        row.getCell(index + 2).numFmt = numberFormat(column.unit);
      });
    };
    for (const row of table.rows) write(row.label, row.values);
    if (table.totals) write('Total', table.totals, true);

    sheet.getColumn(1).width = 34;
    table.columns.forEach((column, index) => {
      sheet.getColumn(index + 2).width = Math.min(28, Math.max(12, column.label.length + 4));
    });

    const data = await workbook.xlsx.writeBuffer();
    return Buffer.from(data as ArrayBuffer);
  }

  async pdfDocument(table: ExportTable): Promise<Buffer> {
    const head = [table.dimensionLabel, ...table.columns.map((column) => column.label)]
      .map((label, index) => `<th${index === 0 ? '' : ' class="num"'}>${escapeHtml(label)}</th>`)
      .join('');
    const body = table.rows
      .map(
        (row) =>
          `<tr><td>${escapeHtml(row.label)}</td>${row.values
            .map((value, index) => `<td class="num">${escapeHtml(display(value, table.columns[index]!.unit, table.currency))}</td>`)
            .join('')}</tr>`,
      )
      .join('');
    const totals = table.totals
      ? `<tfoot><tr><td>Total</td>${table.totals
          .map((value, index) => `<td class="num">${escapeHtml(display(value, table.columns[index]!.unit, table.currency))}</td>`)
          .join('')}</tr></tfoot>`
      : '';
    const notes = (table.notes ?? []).map((note) => `<p class="note">${escapeHtml(note)}</p>`).join('');
    const landscape = table.columns.length > 5;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      @page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 16mm 14mm; }
      body { font-family: Inter, -apple-system, Segoe UI, Roboto, Arial, sans-serif; color: #191919; font-size: 10.5px; }
      h1 { font-size: 18px; margin: 0 0 2px; }
      .sub { color: #666; margin: 0 0 12px; }
      .note { color: #666; font-style: italic; margin: 0 0 6px; }
      table { width: 100%; border-collapse: collapse; }
      th { text-align: left; font-weight: 600; border-bottom: 1px solid #cbd5e1; padding: 6px 6px; background: #f1f5f9; }
      td { padding: 5px 6px; border-bottom: 1px solid #eef2f6; }
      .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
      tfoot td { font-weight: 600; border-top: 1px solid #cbd5e1; border-bottom: none; }
      tr { page-break-inside: avoid; }
    </style></head><body>
      <h1>${escapeHtml(table.title)}</h1>
      <p class="sub">${escapeHtml(table.subtitle)}</p>
      ${notes}
      <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${totals}</table>
    </body></html>`;
    return this.pdf.render(html, { footerText: table.workspace });
  }
}

export function dimensionLabel(groupBy: keyof typeof METRIC_DIMENSION_LABELS): string {
  return METRIC_DIMENSION_LABELS[groupBy];
}

function headerWithUnit(column: ExportTable['columns'][number], currency: string): string {
  if (column.unit === 'money') return `${column.label} (${currency})`;
  if (column.unit === 'percent') return `${column.label} (%)`;
  if (column.unit === 'days') return `${column.label} (days)`;
  return column.label;
}

/** Raw export value: money in major units, percent ×100, days to 1 dp. */
function exportValue(value: number | string | null, unit: ExportTable['columns'][number]['unit']): number | string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  switch (unit) {
    case 'money':
      return Math.round(value) / 100;
    case 'percent':
      return Math.round(value * 1000) / 10;
    case 'days':
      return Math.round(value * 10) / 10;
    default:
      return value;
  }
}

function xlsxValue(value: number | string | null, unit: ExportTable['columns'][number]['unit']): number | string | null {
  const raw = exportValue(value, unit);
  return typeof raw === 'string' ? safeText(raw) : raw;
}

function numberFormat(unit: ExportTable['columns'][number]['unit']): string {
  switch (unit) {
    case 'money':
      return '#,##0.00';
    case 'percent':
      return '0.0';
    case 'days':
      return '0.0';
    case 'count':
      return '#,##0';
    default:
      return 'General';
  }
}

function display(value: number | string | null, unit: ExportTable['columns'][number]['unit'], currency: string): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (unit === 'text' || unit === 'date') return String(value);
  return formatMetricValue(value, unit, currency);
}

/** Neutralises spreadsheet formulas in text. */
export function safeText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function csvCell(value: number | string | null): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const text = safeText(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function sheetName(title: string): string {
  // Excel: ≤ 31 chars, none of : \ / ? * [ ]
  return title.replace(/[:\\/?*[\]]/g, ' ').slice(0, 31) || 'Report';
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** `report-name-2026-12-19.xlsx` */
export function exportFilename(title: string, extension: string, now = new Date()): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
  return `${slug || 'report'}-${now.toISOString().slice(0, 10)}.${extension}`;
}
