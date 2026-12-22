import { STANDARD_REPORTS, assertReportCatalogue } from '@talentflow/types';

import { ReportExportService, exportFilename, safeText, type ExportTable } from './report-export.service';

const TABLE: ExportTable = {
  title: 'Revenue by client',
  subtitle: 'Acme · This year',
  workspace: 'Acme',
  currency: 'USD',
  dimensionLabel: 'Client',
  columns: [
    { label: 'Placements', unit: 'count' },
    { label: 'Fees', unit: 'money' },
    { label: 'Conversion', unit: 'percent' },
    { label: 'Time to fill', unit: 'days' },
  ],
  rows: [
    { label: '=HYPERLINK("http://evil","x")', values: [3, 1_234_567, 0.4567, 12.34] },
    { label: 'Northwind, "Ltd"', values: [1, null, null, null] },
  ],
  totals: [4, 1_234_567, 0.5, 12.3],
};

describe('standard reports', () => {
  it('defines fifteen reports over catalogued metrics with valid breakdowns', () => {
    expect(STANDARD_REPORTS).toHaveLength(15);
    expect(new Set(STANDARD_REPORTS.map((report) => report.key)).size).toBe(15);
    expect(assertReportCatalogue()).toEqual([]);
  });

  it('excludes margin and fees from the client scorecard when shared with a client', () => {
    const scorecard = STANDARD_REPORTS.find((report) => report.key === 'client_scorecard');
    expect(scorecard?.clientSafeExcludes).toContain('placement_fees');
  });
});

describe('report exports', () => {
  const exporter = new ReportExportService({ render: jest.fn() } as never);

  it('writes CSV with raw numbers, totals and neutralised formulas', () => {
    const text = exporter.csv(TABLE).toString('utf8');
    const lines = text.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines[0]).toBe('Client,Placements,Fees (USD),Conversion (%),Time to fill (days)');
    expect(lines[1]).toBe(`"'=HYPERLINK(""http://evil"",""x"")",3,12345.67,45.7,12.3`);
    expect(lines[2]).toBe('"Northwind, ""Ltd""",1,,,');
    expect(lines[3]).toBe('Total,4,12345.67,50,12.3');
  });

  it('writes an XLSX workbook', async () => {
    const buffer = await exporter.xlsx(TABLE);
    // XLSX is a zip: "PK" signature.
    expect(buffer.subarray(0, 2).toString('latin1')).toBe('PK');
  });

  it('escapes formulas and names files predictably', () => {
    expect(safeText('+1')).toBe("'+1");
    expect(safeText('-x')).toBe("'-x");
    expect(safeText('@SUM')).toBe("'@SUM");
    expect(safeText('Acme')).toBe('Acme');
    expect(exportFilename('Revenue by client', 'csv', new Date('2026-12-19T10:00:00Z'))).toBe('revenue-by-client-2026-12-19.csv');
  });
});
