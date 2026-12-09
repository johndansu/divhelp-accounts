import { sumKobo } from '@divhelp/accounting';
import { amountInWords, formatBalance, formatNaira, kobo } from '@divhelp/shared';
import type { Debtor } from '../local/debtors.js';
import { monthName, type RunSlip } from '../local/payroll.js';
import type { ReceiptData, School } from '../local/receipts.js';
import type { CountLine } from '../local/stock.js';
import type { StudentAccount } from '../local/students.js';
import { formatDay, formatMoment, todayIso } from '../ui/dates.js';
import type { Paper, PaperPart, PaperRow } from './paper.js';

// Every paper, built once from the PC's figures (docs/10 §2, approved by John 8 Dec 2026).
// PaperSheet prints it; paper-pdf draws the same parts into a PDF.

const money = (amount: bigint) => formatNaira(kobo(amount));
const balance = (amount: bigint) => formatBalance(kobo(amount));
const words = (amount: bigint) => amountInWords(kobo(amount));

/** Who is signed in, for "Printed on … by …". Set by the session (session.tsx). */
let printer = '';
export function setPrinter(name: string): void {
  printer = name;
}

/** "Printed on 8 Dec 2026, 14:05 by Ada Obi". */
export function printedLine(now = new Date()): string {
  const when = formatMoment(now.toISOString());
  return printer === '' ? `Printed on ${when}` : `Printed on ${when} by ${printer}`;
}

const facts = (pairs: readonly (readonly [string, string])[]): PaperPart => ({
  kind: 'facts',
  pairs: pairs.filter(([, value]) => value !== ''),
});

/** "Pay into: Access Bank · Div-Help Schools · 0123456789", one line per account. */
function payInto(school: School, admissionNo: string): PaperPart[] {
  if (school.banks.length === 0) return [];
  return [
    ...school.banks.map((bank): PaperPart => ({
      kind: 'text',
      text: `Pay into: ${bank.bank} · ${bank.accountName} · ${bank.accountNumber}`,
    })),
    { kind: 'text', text: `Quote the admission number ${admissionNo} as the reference.` },
  ];
}

/** docs/10 §2.1: the term's bill as posted, the balance brought forward and the total due. */
export function billPaper(account: StudentAccount, school: School): Paper {
  const bill = account.printedBill;
  const who = facts([
    ['Student', account.name],
    ['Admission number', account.details.admissionNo],
    ['Class', account.className],
    ['Parent or guardian', account.guardian?.fullName ?? ''],
    ...(bill === null
      ? []
      : ([
          ['Bill number', bill.billNo],
          ['Date', formatDay(bill.issuedOn)],
          ['Pay by', formatDay(bill.payBy)],
        ] as const)),
  ]);
  const parts: PaperPart[] = [who];
  if (bill === null) {
    parts.push({
      kind: 'text',
      text: `No bill has been made for ${account.term?.label ?? 'this term'} yet.`,
    });
  } else {
    const brought = bill.broughtForwardKobo;
    parts.push({
      kind: 'table',
      columns: [{ label: 'Item' }, { label: 'Amount', right: true }],
      rows: bill.lines.map((line) => [
        line.description,
        money(line.lineKind === 'discount' ? -line.amountKobo : line.amountKobo),
      ]),
      subtotals: [
        ["This term's bill", money(bill.netKobo)],
        ...(brought === 0n
          ? []
          : [
              brought > 0n
                ? ['Balance brought forward', money(brought)]
                : ['Credit brought forward', money(brought)],
            ]),
      ],
      totals: [['Total due', money(bill.netKobo + brought)]],
    });
    parts.push(...payInto(school, account.details.admissionNo));
    if (school.billFooter !== '') parts.push({ kind: 'text', text: school.billFooter });
  }
  parts.push({
    kind: 'amount',
    label: 'Balance on the account today',
    amount: balance(account.balanceKobo),
    grey: true,
  });
  return {
    label: `Bill for ${account.name}`,
    school,
    title: 'Bill',
    right: account.term?.label ?? '',
    parts,
    printed: printedLine(),
  };
}

/**
 * The breakdown for parents (docs/04 A5, docs/10 §2.7): what is still unpaid, item by item,
 * oldest term first, and this session's payments, so a parent can check it.
 */
export function breakdownPaper(account: StudentAccount, school: School): Paper {
  const { owed } = account;
  const rows: PaperRow[] = owed.terms.flatMap((term): PaperRow[] => [
    { heading: term.label },
    ...term.lines.map((line): PaperRow => [
      line.description,
      money(line.netKobo),
      money(line.paidKobo),
      money(line.outstandingKobo),
    ]),
  ]);
  const parts: PaperPart[] = [
    facts([
      ['To', account.guardian?.fullName ?? ''],
      ['Student', account.name],
      ['Admission number', account.details.admissionNo],
      ['Class', account.className],
    ]),
    {
      kind: 'table',
      columns: [
        { label: 'Item' },
        { label: 'Billed', right: true },
        { label: 'Paid', right: true },
        { label: 'Still owed', right: true },
      ],
      rows,
      subtotals:
        owed.otherKobo === 0n
          ? []
          : [
              [
                owed.otherKobo > 0n ? 'Other amounts owed' : 'Less credit held',
                '',
                '',
                money(owed.otherKobo),
              ],
            ],
      totals: [['Total owed', '', '', money(owed.owedKobo)]],
      empty: 'Nothing is owed.',
    },
    { kind: 'text', text: 'Billed amounts are after any discount.', grey: true },
    account.sessionPayments.length === 0
      ? { kind: 'text', text: 'No payments received this session.' }
      : {
          kind: 'table',
          caption: 'Payments received this session',
          columns: [
            { label: 'Date paid' },
            { label: 'Receipt' },
            { label: 'Method' },
            { label: 'Amount', right: true },
          ],
          rows: account.sessionPayments.map((payment) => [
            formatDay(payment.postedOn),
            payment.receiptNo ?? '',
            payment.method,
            money(payment.amountKobo),
          ]),
        },
    ...(school.banks.length === 0
      ? [
          {
            kind: 'text',
            text: "Please pay into the school's bank account. Thank you.",
          } as PaperPart,
        ]
      : payInto(school, account.details.admissionNo)),
  ];
  return {
    label: `Breakdown for ${account.name}`,
    school,
    title: 'Breakdown of fees owed',
    right: formatDay(todayIso()),
    parts,
    printed: printedLine(),
  };
}

/** docs/10 §2.2: a receipt, with the amount in words and what it paid for. */
export function receiptPaper(receipt: ReceiptData): Paper {
  const parts: PaperPart[] = [
    facts([
      ['Date paid', formatDay(receipt.postedOn)],
      ['Student', receipt.student],
      ['Admission number', receipt.admissionNo],
      ['Class', receipt.className],
      ['Term', receipt.term],
      ['Method', receipt.method],
      ['Reference', receipt.reference],
      ['Paid into', receipt.account],
    ]),
    {
      kind: 'amount',
      label: 'Amount received',
      amount: money(receipt.amountKobo),
      words: words(receipt.amountKobo),
    },
  ];
  if (receipt.reversal !== null) {
    parts.push({
      kind: 'text',
      text: `Reversed on ${formatDay(receipt.reversal.on)}${receipt.reversal.reason ? `: ${receipt.reversal.reason}` : ''}`,
    });
  }
  if (receipt.paidTowards.length > 0) {
    parts.push({
      kind: 'table',
      columns: [{ label: 'Paid towards' }, { label: 'Amount', right: true }],
      rows: receipt.paidTowards.map((line) => [line.label, money(line.amountKobo)]),
    });
  }
  parts.push(
    {
      kind: 'amount',
      label: 'Balance after this payment',
      amount: balance(receipt.balanceAfterKobo),
      grey: true,
    },
    {
      kind: 'text',
      text: `Received by ${receipt.recordedBy || 'the accounts office'} on ${formatMoment(receipt.recordedAt)}`,
      grey: true,
    },
  );
  return {
    label: `Receipt ${receipt.receiptNo}`,
    school: receipt.school,
    title: 'Receipt',
    right: receipt.receiptNo,
    rightIsCode: true,
    parts,
    voided: receipt.void ? (receipt.reversal?.reason ?? 'this payment was reversed') : null,
    printed: printedLine(),
  };
}

/** docs/10 §2.3: one payslip a page, the bank's last 4 digits only (rule 14). */
export function payslipPaper(slip: RunSlip, month: string, school: School): Paper {
  const lineRows = (lines: RunSlip['earnings']) =>
    lines.map((line) => [line.name, money(line.amountKobo ?? 0n)]);
  const parts: PaperPart[] = [
    facts([
      ['Staff', slip.fullName],
      ['Staff number', slip.staffNo],
      ['Role', slip.roleTitle],
      [
        'Days paid',
        slip.daysEmployed < slip.daysInMonth ? `${slip.daysEmployed} of ${slip.daysInMonth}` : '',
      ],
      ['Paid into', slip.bankLast4 === '' ? '' : `${slip.bankName} ···· ${slip.bankLast4}`.trim()],
    ]),
    {
      kind: 'table',
      columns: [{ label: 'Earnings' }, { label: 'Amount', right: true }],
      rows: lineRows(slip.earnings),
      subtotals: [['Gross pay', money(slip.grossKobo)]],
    },
  ];
  if (slip.deductions.length > 0) {
    parts.push({
      kind: 'table',
      columns: [{ label: 'Deductions' }, { label: 'Amount', right: true }],
      rows: lineRows(slip.deductions),
      subtotals: [['Total deductions', money(slip.totalDeductionsKobo)]],
    });
  }
  parts.push({
    kind: 'amount',
    label: 'Net pay',
    amount: money(slip.netKobo),
    words: words(slip.netKobo),
  });
  if (slip.employer.length > 0) {
    parts.push({
      kind: 'text',
      text: `Paid by the school on top (not taken from your pay): ${slip.employer
        .map((line) => `${line.name} ${money(line.amountKobo ?? 0n)}`)
        .join(', ')}.`,
      grey: true,
    });
  }
  return {
    label: `Payslip for ${slip.fullName}`,
    school,
    title: 'Payslip',
    right: monthName(month),
    parts,
    printed: printedLine(),
  };
}

/** docs/10 §2.4: the debtors list with the filters chosen, so the paper says what it lists. */
export function debtorsPaper(
  rows: readonly Debtor[],
  school: School,
  filters: string,
  totals: { count: number; totalKobo: bigint },
): Paper {
  return {
    label: 'Debtors list',
    school,
    title: 'Debtors',
    right: formatDay(todayIso()),
    // Seven columns: across the page, as the debtors screen shows them (docs/10 §2.4).
    landscape: true,
    parts: [
      facts([
        ['Showing', filters],
        ['Students owing', totals.count.toLocaleString('en-NG')],
        ['Total owed', money(totals.totalKobo)],
      ]),
      {
        kind: 'table',
        columns: [
          { label: 'Student' },
          { label: 'Admission number' },
          { label: 'Class' },
          { label: 'Owed', right: true },
          { label: 'Of which arrears', right: true },
          { label: 'Last payment' },
          { label: 'Guardian phone' },
        ],
        rows: rows.map((row) => [
          row.left ? `${row.name} (left school)` : row.name,
          row.admissionNo,
          row.className,
          money(row.owedKobo),
          money(row.arrearsKobo),
          row.lastPaymentOn === null ? 'None' : formatDay(row.lastPaymentOn),
          row.guardianPhone ?? '',
        ]),
        totals: [
          [
            'Total',
            '',
            '',
            money(totals.totalKobo),
            money(sumKobo(rows.map((row) => row.arrearsKobo))),
            '',
            '',
          ],
        ],
        empty: 'Nobody owes anything.',
        small: true,
      },
    ],
    printed: printedLine(),
  };
}

/** docs/10 §2.5: a box to write in, and no quantity from the PC, so the count is not copied. */
export function countPaper(lines: readonly CountLine[], countedOn: string, school: School): Paper {
  return {
    label: 'Stock count sheet',
    school,
    title: 'Stock count sheet',
    right: `Started ${formatDay(countedOn)}`,
    parts: [
      {
        kind: 'table',
        columns: [
          { label: 'Item' },
          { label: 'Code' },
          { label: 'Unit' },
          { label: 'Counted', box: true },
        ],
        rows: lines.map((line) => [line.name, line.sku, line.unit, '']),
        empty: 'No stock items to count.',
      },
      {
        kind: 'text',
        text: 'Counted by __________________ Checked by __________________ Date __________',
      },
    ],
    printed: printedLine(),
  };
}
