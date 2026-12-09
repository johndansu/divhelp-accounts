import type { ReportView } from '@divhelp/reports';
import { describe, expect, it } from 'vitest';
import { csvText } from './csv.js';
import { reportCsv } from './report-csv.js';

// docs/09 §1: the CSV lays a report out as the Excel file does, amounts exact from the kobo.

const view: ReportView = {
  report: 'term-fees',
  title: 'Term fees',
  period: 'First Term 2026/2027',
  filters: ['Year 7'],
  tables: [
    {
      heading: 'By class',
      columns: [
        { label: 'Class', kind: 'text' },
        { label: 'Students', kind: 'count' },
        { label: 'Billed (₦)', kind: 'money' },
        { label: 'Collected', kind: 'percent' },
        { label: 'Last payment', kind: 'date' },
      ],
      rows: [
        ['Year 7', 99, 1_234_567_89n, 4494n, '2026-10-01'],
        ['Year 8', 0, -50n, -5n, null],
      ],
      totals: [['Total', 99, 1_234_567_39n, 4494n, null]],
    },
    { columns: [{ label: 'Note', kind: 'text' }], rows: [], empty: 'No notes.' },
  ],
  headlineKobo: 1_234_567_39n,
  rowCount: 2,
} as unknown as ReportView;

describe('reportCsv', () => {
  it('writes the title, filters, each table, its lines and totals', () => {
    expect(csvText(reportCsv(view)).split('\r\n')).toEqual([
      '\uFEFFTerm fees',
      'First Term 2026/2027',
      'Showing: Year 7',
      '',
      'By class',
      'Class,Students,Billed (₦),Collected,Last payment',
      'Year 7,99,1234567.89,44.94%,2026-10-01',
      'Year 8,0,-0.50,-0.05%,',
      'Total,99,1234567.39,44.94%,',
      '',
      'Note',
      'No notes.',
      '',
    ]);
  });
});
