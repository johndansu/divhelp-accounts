import type { Debtor } from '../local/debtors.js';
import type { RunSlip } from '../local/payroll.js';
import { contactLine, type ReceiptData, type School } from '../local/receipts.js';
import type { CountLine } from '../local/stock.js';
import type { StudentAccount } from '../local/students.js';
import { PaperSheet } from './PaperSheet.js';
import {
  billPaper,
  breakdownPaper,
  countPaper,
  debtorsPaper,
  payslipPaper,
  receiptPaper,
} from './papers.js';

// What goes on the paper (docs/10). Each sheet is built once in papers.ts; PaperSheet prints
// it and paper-pdf draws the same parts into the PDF, so the two never differ.

/** The school's crest beside its name, motto, sites and phone (docs/05 §8, docs/10). */
export function Letterhead({ school }: { school: School }) {
  return (
    <header className="sheet__head">
      {school.logoUrl !== null && (
        // The name sits beside it, so the crest needs no words of its own.
        <img className="sheet__crest" src={school.logoUrl} alt="" />
      )}
      <div className="sheet__lines">
        <div className="sheet__school">{school.name}</div>
        {school.motto !== '' && <div className="sheet__motto">{school.motto}</div>}
        {school.addresses.map((line) => (
          <div key={line} className="sheet__grey">
            {line}
          </div>
        ))}
        {contactLine(school) && <div className="sheet__grey">{contactLine(school)}</div>}
      </div>
    </header>
  );
}

export function ReceiptSheet({ receipt }: { receipt: ReceiptData }) {
  return <PaperSheet paper={receiptPaper(receipt)} />;
}

export function BillSheet({ account, school }: { account: StudentAccount; school: School }) {
  return <PaperSheet paper={billPaper(account, school)} />;
}

export function BreakdownSheet({ account, school }: { account: StudentAccount; school: School }) {
  return <PaperSheet paper={breakdownPaper(account, school)} />;
}

export function DebtorsSheet({
  rows,
  school,
  filters,
  totals,
}: {
  rows: readonly Debtor[];
  school: School;
  filters: string;
  totals: { count: number; totalKobo: bigint };
}) {
  return <PaperSheet paper={debtorsPaper(rows, school, filters, totals)} />;
}

export function PayslipSheet({
  slip,
  month,
  school,
}: {
  slip: RunSlip;
  month: string;
  school: School;
}) {
  return <PaperSheet paper={payslipPaper(slip, month, school)} />;
}

export function CountSheet({
  lines,
  countedOn,
  school,
}: {
  lines: readonly CountLine[];
  countedOn: string;
  school: School;
}) {
  return <PaperSheet paper={countPaper(lines, countedOn, school)} />;
}

export interface LabelAsset {
  readonly id: string;
  readonly tagCode: string;
  readonly name: string;
}

/** 21 labels to an A4 sheet, 3 across and 7 down, each 63.5 by 38.1 mm (John, 6 Dec 2026). */
export const LABELS_PER_SHEET = 21;

/** Asset tag labels: the school's name, the tag large, and the asset's name. No barcode. */
export function AssetLabelSheets({
  assets,
  school,
}: {
  assets: readonly LabelAsset[];
  school: School;
}) {
  const sheets: LabelAsset[][] = [];
  for (let start = 0; start < assets.length; start += LABELS_PER_SHEET) {
    sheets.push(assets.slice(start, start + LABELS_PER_SHEET));
  }
  return (
    <>
      {sheets.map((sheet, index) => (
        <div className="labels" key={sheet[0]?.id ?? index} aria-label={`Label sheet ${index + 1}`}>
          {sheet.map((asset) => (
            <div className="label" key={asset.id}>
              <span className="label__school">{school.name}</span>
              <span className="label__tag">{asset.tagCode}</span>
              <span className="label__name">{asset.name}</span>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}
