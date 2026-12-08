import { describe, expect, it } from 'vitest';
import { canOpenReport, REPORT_IDS, REPORTS } from './catalogue.js';
import { decodeView, encodeView, type ReportView } from './view.js';
import { dayWords, lagosDate, lagosTime, monthWords, rangeWords, termLabel } from './words.js';

describe('a report travels to the phone without losing a kobo', () => {
  it('keeps money as whole kobo through JSON, and leaves names that look like numbers alone', () => {
    const view: ReportView = {
      report: 'term-fees',
      title: 'Term fees',
      period: 'First Term 2026/2027',
      filters: ['By class'],
      tables: [
        {
          columns: [
            { label: 'Class', kind: 'text' },
            { label: 'Expected', kind: 'money' },
            { label: 'Rate', kind: 'percent' },
          ],
          rows: [['JSS 1', 9_007_199_254_740_993n, 4494n]],
          totals: [['Total', -5n, null]],
        },
      ],
      headlineKobo: 9_007_199_254_740_993n,
      rowCount: 1,
    };
    const travelled = decodeView(JSON.parse(JSON.stringify(encodeView(view))));
    expect(travelled).toEqual(view);
  });
});

describe('the school’s words', () => {
  it('days, ranges, months and terms', () => {
    expect(dayWords('2026-12-08')).toBe('8 Dec 2026');
    expect(rangeWords('2026-11-01', '2026-11-30')).toBe('1 to 30 Nov 2026');
    expect(rangeWords('2026-11-23', '2026-12-04')).toBe('23 Nov 2026 to 4 Dec 2026');
    expect(rangeWords('2026-12-08', '2026-12-08')).toBe('8 Dec 2026');
    expect(monthWords('2026-11')).toBe('November 2026');
    expect(termLabel('first', '2026/2027')).toBe('First Term 2026/2027');
  });

  it('times in Lagos, an hour ahead of UTC, however they are stored', () => {
    expect(lagosTime('2026-12-08T13:05:00.000Z')).toBe('14:05');
    // As the office PC keeps them, in the server's own text.
    expect(lagosTime('2026-12-08 13:05:00.123456+00')).toBe('14:05');
    expect(lagosDate('2026-12-08 23:30:00+00')).toBe('2026-12-09');
    expect(lagosTime('not a time')).toBe('');
  });
});

describe('who may open each report (docs/09 §1)', () => {
  it('lists every report once; Bank and cash and the audit log are for Admins and the Proprietor', () => {
    expect(REPORTS.map((report) => report.id)).toEqual([...REPORT_IDS]);
    for (const id of REPORT_IDS) {
      const limited = id === 'bank-cash' || id === 'audit-log';
      expect(canOpenReport('accountant', id), id).toBe(!limited);
      expect(canOpenReport('admin', id), id).toBe(true);
      expect(canOpenReport('proprietor', id), id).toBe(true);
    }
  });
});
