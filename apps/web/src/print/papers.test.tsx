import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Debtor } from '../local/debtors.js';
import type { RunSlip } from '../local/payroll.js';
import type { ReceiptData, School } from '../local/receipts.js';
import type { CountLine } from '../local/stock.js';
import type { StudentAccount } from '../local/students.js';
import type { Paper } from './paper.js';
import { papersPdf } from './paper-pdf.js';
import { PaperSheet } from './PaperSheet.js';
import {
  billPaper,
  breakdownPaper,
  countPaper,
  debtorsPaper,
  payslipPaper,
  receiptPaper,
  setPrinter,
} from './papers.js';

// docs/10 §4: each template's parts from fixed figures, and the PDF says what the printout says.

const schools: School = {
  name: 'Div-Help Schools',
  motto: 'God Our Helper.',
  addresses: ['16 Orobiyi Street, off Arowojobe Street, Oshodi, Lagos'],
  phone: '0701 631 1728',
  email: 'divhelpschools@gmail.com',
  logoUrl: '/logos/div-help-schools.png',
  banks: [{ bank: 'Access Bank', accountName: 'Div-Help Schools', accountNumber: '0123456789' }],
  billFooter: 'School resumes on 7 Sep 2026.',
};
const office: School = { ...schools, logoUrl: null, banks: [], billFooter: '' };

const line = (entryId: string, description: string, net: bigint, paid: bigint) => ({
  entryId,
  description,
  netKobo: net,
  paidKobo: paid,
  outstandingKobo: net - paid,
});

const account = {
  id: 's1',
  name: 'Chidera Okafor',
  details: { admissionNo: 'DHS/2021/0061' },
  className: 'Grade 3',
  guardian: { fullName: 'Mrs Ngozi Okafor' },
  term: { label: 'First Term 2026/2027' },
  balanceKobo: 11_800_000n,
  printedBill: {
    billNo: 'B-2026T1-0042',
    issuedOn: '2026-09-01',
    payBy: '2026-09-07',
    lines: [
      { description: 'Tuition', lineKind: 'charge', amountKobo: 15_000_000n },
      { description: 'Development levy', lineKind: 'charge', amountKobo: 1_800_000n },
      { description: 'School bus', lineKind: 'charge', amountKobo: 4_500_000n },
      {
        description: 'Sibling discount (10% of tuition)',
        lineKind: 'discount',
        amountKobo: 1_500_000n,
      },
    ],
    netKobo: 19_800_000n,
    broughtForwardKobo: 2_000_000n,
  },
  owed: {
    owedKobo: 11_800_000n,
    otherKobo: 0n,
    terms: [
      {
        termId: 't0',
        label: 'Third Term 2025/2026',
        owedKobo: 2_000_000n,
        lines: [line('e0', 'Tuition', 15_000_000n, 13_000_000n)],
      },
      {
        termId: 't1',
        label: 'First Term 2026/2027',
        owedKobo: 9_800_000n,
        lines: [line('e1', 'Tuition', 13_500_000n, 3_700_000n)],
      },
    ],
  },
  sessionPayments: [
    {
      id: 'p1',
      postedOn: '2026-09-10',
      receiptNo: 'A-000123',
      method: 'Bank transfer',
      amountKobo: 10_000_000n,
    },
  ],
} as unknown as StudentAccount;

const receipt: ReceiptData = {
  paymentId: 'p1',
  receiptNo: 'A-000123',
  school: schools,
  studentId: 's1',
  student: 'Chidera Okafor',
  admissionNo: 'DHS/2021/0061',
  className: 'Grade 3',
  amountKobo: 10_000_050n,
  postedOn: '2026-12-08',
  method: 'Bank transfer',
  account: 'Access Bank',
  reference: 'FT26341XYZ',
  term: 'First Term 2026/2027',
  balanceAfterKobo: -200_050n,
  recordedBy: 'Ada Obi',
  // 14:05 wherever the test runs: the paper shows the time where it is printed.
  recordedAt: new Date(2026, 11, 8, 14, 5).toISOString(),
  void: false,
  reversal: null,
  paidTowards: [
    { label: 'Tuition, First Term 2026/2027', amountKobo: 8_000_000n },
    { label: 'Development levy, First Term 2026/2027', amountKobo: 1_800_000n },
    { label: 'Kept as credit', amountKobo: 200_050n },
  ],
};

const slipLine = (componentId: string, name: string, amountKobo: bigint) => ({
  componentId,
  name,
  amountKobo,
  loanId: null,
});

const slip: RunSlip = {
  staffId: 'st1',
  staffNo: 'ST-014',
  fullName: 'Tunde Bello',
  roleTitle: 'Mathematics teacher',
  bankName: 'GTBank',
  bankLast4: '4321',
  payslipId: null,
  daysEmployed: 30,
  daysInMonth: 30,
  grossKobo: 17_000_000n,
  totalDeductionsKobo: 3_605_000n,
  netKobo: 13_395_000n,
  earnings: [
    slipLine('c1', 'Basic salary', 15_000_000n),
    slipLine('c2', 'Transport allowance', 2_000_000n),
  ],
  deductions: [
    slipLine('c3', 'PAYE', 1_245_000n),
    slipLine('c4', 'Pension (8%)', 1_360_000n),
    slipLine('c5', 'Staff loan', 1_000_000n),
  ],
  employer: [slipLine('c6', 'Pension 10%', 1_700_000n)],
  warnings: [],
};

const debtor: Debtor = {
  studentId: 's1',
  name: 'Bayo Debtor',
  admissionNo: 'DHC/2026/0002',
  classId: 'c1',
  className: 'SS 1',
  left: true,
  owedKobo: 11_500_050n,
  arrearsKobo: 1_500_000n,
  lastPaymentOn: '2026-10-01',
  guardianPhone: '08031112222',
  writeOffWaiting: false,
};

const countLine: CountLine = {
  lineId: 'l1',
  itemId: 'i1',
  sku: 'SH-10',
  name: 'Shirt, size 10',
  category: 'Uniform',
  unit: 'piece',
  systemQty: 120n,
  countedQty: null,
};

const papers = (): Record<string, Paper> => ({
  bill: billPaper(account, schools),
  receipt: receiptPaper(receipt),
  voidReceipt: receiptPaper({
    ...receipt,
    void: true,
    reversal: { on: '2026-12-09', reason: 'Entered twice' },
  }),
  payslip: payslipPaper(slip, '2026-11', office),
  debtors: debtorsPaper([debtor], office, 'All classes', { count: 1, totalKobo: 11_500_050n }),
  count: countPaper([countLine], '2026-12-08', office),
  breakdown: breakdownPaper(account, schools),
});

/** Every string the paper shows, as the reader sees it. */
function shown(paper: Paper): string[] {
  const out = [paper.school.name, paper.title, paper.right, paper.printed];
  for (const part of paper.parts) {
    if (part.kind === 'facts') out.push(...part.pairs.flat());
    if (part.kind === 'amount')
      out.push(part.label, part.amount, ...(part.words ? [part.words] : []));
    if (part.kind === 'text') out.push(part.text);
    if (part.kind === 'table') {
      out.push(...part.columns.map((column) => column.label));
      for (const row of [...part.rows, ...(part.subtotals ?? []), ...(part.totals ?? [])]) {
        out.push(...('heading' in row ? [row.heading] : row));
      }
    }
  }
  return out.filter((text) => text !== '');
}

const webRoot = join(import.meta.dirname, '..', '..');

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 8, 14, 5));
  setPrinter('Ada Obi');
  // The PDF loads its fonts and crests by address, as in the browser; here they come from disk.
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.startsWith('/logos/') ? join(webRoot, 'public', url) : join(webRoot, url);
    return new Response(await readFile(path));
  });
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setPrinter('');
});

describe('the papers (docs/10)', () => {
  it('builds each template from the same parts, item by item', () => {
    for (const [name, paper] of Object.entries(papers())) {
      expect(paper.parts, name).toMatchSnapshot(name);
    }
  });

  it('prints a bill with discounts taken off, the total due and where to pay', () => {
    const lines = shown(papers().bill!);
    expect(lines).toEqual(
      expect.arrayContaining([
        'Pay by',
        '7 Sep 2026',
        '−₦15,000',
        "This term's bill",
        '₦198,000',
        'Balance brought forward',
        '₦20,000',
        'Total due',
        '₦218,000',
        'Pay into: Access Bank · Div-Help Schools · 0123456789',
        'Quote the admission number DHS/2021/0061 as the reference.',
        'School resumes on 7 Sep 2026.',
      ]),
    );
  });

  it('shows credit brought forward as a deduction, and leaves the bank off when there is none', () => {
    const credit = {
      ...account,
      printedBill: { ...account.printedBill!, broughtForwardKobo: -500_000n },
    } as StudentAccount;
    const lines = shown(billPaper(credit, office));
    expect(lines).toEqual(
      expect.arrayContaining(['Credit brought forward', '−₦5,000', 'Total due', '₦193,000']),
    );
    expect(lines.some((text) => text.startsWith('Pay into'))).toBe(false);
  });

  it('writes the receipt amount in words, what it paid towards, and who received it', () => {
    const lines = shown(papers().receipt!);
    expect(lines).toEqual(
      expect.arrayContaining([
        'A-000123',
        '₦100,000.50',
        'One hundred thousand naira, fifty kobo only',
        'Kept as credit',
        'Credit ₦2,000.50',
      ]),
    );
    expect(papers().receipt!.voided).toBeNull();
  });

  it('stamps a reversed receipt VOID and says when and why', () => {
    const paper = papers().voidReceipt!;
    expect(paper.voided).toBe('Entered twice');
    expect(shown(paper)).toContain('Reversed on 9 Dec 2026: Entered twice');
  });

  it('shows only the last 4 digits of the staff bank account', () => {
    const lines = shown(papers().payslip!);
    expect(lines).toContain('GTBank ···· 4321');
    expect(lines).toContain(
      'One hundred and thirty-three thousand, nine hundred and fifty naira only',
    );
  });

  it('leaves the PC quantity off the count sheet', () => {
    expect(shown(papers().count!).join(' ')).not.toContain('120');
  });

  it('says who printed each paper and when', () => {
    for (const paper of Object.values(papers())) {
      expect(paper.printed).toBe('Printed on 8 Dec 2026, 14:05 by Ada Obi');
    }
  });

  it('prints and saves the same words: every line of each paper is in its page and its PDF', async () => {
    for (const [name, paper] of Object.entries(papers())) {
      const page = renderToStaticMarkup(<PaperSheet paper={paper} />)
        .replace(/<[^>]+>/g, ' ')
        .replace(/&#x27;/g, "'")
        .replace(/&amp;/g, '&');
      const { blob, texts } = await papersPdf([paper], paper.label);
      const pdf = texts.join(' ');
      for (const text of shown(paper)) {
        expect(page, `${name}: printout`).toContain(text);
        // A long note wraps onto two lines in the PDF; the words are the same.
        expect(pdf.replace(/\s+/g, ' '), `${name}: PDF`).toContain(text);
      }
      expect(blob.type).toBe('application/pdf');
      expect(blob.size).toBeGreaterThan(1000);
    }
    // Seven PDFs, each fitting two fonts: a few seconds alone, more while other tests run.
  }, 30_000);
});
