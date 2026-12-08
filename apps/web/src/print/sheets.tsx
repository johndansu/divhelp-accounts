import { sumKobo } from '@divhelp/accounting';
import { formatBalance, formatNaira, kobo } from '@divhelp/shared';
import { Fragment } from 'react';
import type { Debtor } from '../local/debtors.js';
import { monthName, type RunSlip } from '../local/payroll.js';
import { contactLine, type ReceiptData, type School } from '../local/receipts.js';
import type { CountLine } from '../local/stock.js';
import type { StudentAccount } from '../local/students.js';
import { formatDay, formatMoment, todayIso } from '../ui/dates.js';

// What goes on the paper. These are the step 07 layouts; step 15 (prompt 15, docs/10) makes
// the full templates, with the amount in words and the school's bank details.

const money = (amount: bigint) => formatNaira(kobo(amount));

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
  const facts: [string, string][] = [
    ['Date paid', formatDay(receipt.postedOn)],
    ['Student', receipt.student],
    ['Admission number', receipt.admissionNo],
    ['Class', receipt.className],
    ['Term', receipt.term],
    ['Method', receipt.method],
    ['Paid into', receipt.account],
    ['Reference', receipt.reference],
  ];
  return (
    <article className="sheet" aria-label={`Receipt ${receipt.receiptNo}`}>
      <Letterhead school={receipt.school} />
      <div className="sheet__title">
        <span>Receipt</span>
        <span className="code">{receipt.receiptNo}</span>
      </div>
      <dl className="sheet__facts">
        {facts
          .filter(([, value]) => value !== '')
          .map(([label, value]) => (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
      </dl>
      <div className="sheet__amount">
        <span>Amount paid</span>
        <span className="money">{money(receipt.amountKobo)}</span>
      </div>
      <div className="sheet__amount sheet__grey">
        <span>Balance after this payment</span>
        <span className="money">{formatBalance(kobo(receipt.balanceAfterKobo))}</span>
      </div>
      <p className="sheet__grey">
        Recorded by {receipt.recordedBy || 'the accounts office'} on{' '}
        {formatMoment(receipt.recordedAt)}
      </p>
      {receipt.void && (
        <div className="sheet__void" aria-label="Void: this payment was reversed">
          VOID
        </div>
      )}
    </article>
  );
}

export function BillSheet({ account, school }: { account: StudentAccount; school: School }) {
  const total = (pick: (line: StudentAccount['bill'][number]) => bigint) =>
    sumKobo(account.bill.map(pick));
  return (
    <article className="sheet" aria-label={`Bill for ${account.name}`}>
      <Letterhead school={school} />
      <div className="sheet__title">
        <span>Bill</span>
        <span>{account.term?.label}</span>
      </div>
      <dl className="sheet__facts">
        <dt>Student</dt>
        <dd>{account.name}</dd>
        <dt>Admission number</dt>
        <dd>{account.details.admissionNo}</dd>
        {account.className && (
          <>
            <dt>Class</dt>
            <dd>{account.className}</dd>
          </>
        )}
        {account.guardian && (
          <>
            <dt>Parent or guardian</dt>
            <dd>{account.guardian.fullName}</dd>
          </>
        )}
      </dl>
      <table className="sheet__table">
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col" className="money">
              Amount
            </th>
            <th scope="col" className="money">
              Paid so far
            </th>
            <th scope="col" className="money">
              Remaining
            </th>
          </tr>
        </thead>
        <tbody>
          {account.bill.map((line) => (
            <tr key={line.entryId}>
              <td>{line.description}</td>
              <td className="money">{money(line.netKobo)}</td>
              <td className="money">{money(line.paidKobo)}</td>
              <td className="money">{money(line.outstandingKobo)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td className="money">{money(total((line) => line.netKobo))}</td>
            <td className="money">{money(total((line) => line.paidKobo))}</td>
            <td className="money">{money(total((line) => line.outstandingKobo))}</td>
          </tr>
        </tfoot>
      </table>
      <div className="sheet__amount">
        <span>Balance on the account</span>
        <span className="money">{formatBalance(kobo(account.balanceKobo))}</span>
      </div>
      <p className="sheet__grey">Printed on {formatDay(todayIso())}</p>
    </article>
  );
}

/**
 * The breakdown for parents (docs/04 A5, John 6 Dec 2026): what is still unpaid, item by
 * item, oldest term first, and this session's payments, so a parent can check it.
 */
export function BreakdownSheet({ account, school }: { account: StudentAccount; school: School }) {
  const { owed } = account;
  return (
    <article className="sheet" aria-label={`Breakdown for ${account.name}`}>
      <Letterhead school={school} />
      <div className="sheet__title">
        <span>Breakdown of fees owed</span>
        <span>{formatDay(todayIso())}</span>
      </div>
      <dl className="sheet__facts">
        {account.guardian && (
          <>
            <dt>To</dt>
            <dd>{account.guardian.fullName}</dd>
          </>
        )}
        <dt>Student</dt>
        <dd>{account.name}</dd>
        <dt>Admission number</dt>
        <dd>{account.details.admissionNo}</dd>
        {account.className && (
          <>
            <dt>Class</dt>
            <dd>{account.className}</dd>
          </>
        )}
      </dl>
      <table className="sheet__table">
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col" className="money">
              Billed
            </th>
            <th scope="col" className="money">
              Paid
            </th>
            <th scope="col" className="money">
              Still owed
            </th>
          </tr>
        </thead>
        {owed.terms.map((term) => (
          <tbody key={term.termId}>
            <tr className="sheet__group">
              <th scope="colgroup" colSpan={4}>
                {term.label}
              </th>
            </tr>
            {term.lines.map((line) => (
              <tr key={line.entryId}>
                <td>{line.description}</td>
                <td className="money">{money(line.netKobo)}</td>
                <td className="money">{money(line.paidKobo)}</td>
                <td className="money">{money(line.outstandingKobo)}</td>
              </tr>
            ))}
          </tbody>
        ))}
        {owed.otherKobo !== 0n && (
          <tbody>
            <tr>
              <td colSpan={3}>{owed.otherKobo > 0n ? 'Other amounts owed' : 'Less credit held'}</td>
              <td className="money">{money(owed.otherKobo)}</td>
            </tr>
          </tbody>
        )}
        <tfoot>
          <tr>
            <th scope="row" colSpan={3}>
              Total owed
            </th>
            <td className="money">{money(owed.owedKobo)}</td>
          </tr>
        </tfoot>
      </table>
      <p className="sheet__grey">Billed amounts are after any discount.</p>
      {account.sessionPayments.length === 0 ? (
        <p>No payments received this session.</p>
      ) : (
        <table className="sheet__table">
          <caption className="sheet__caption">Payments received this session</caption>
          <thead>
            <tr>
              <th scope="col">Date paid</th>
              <th scope="col">Receipt</th>
              <th scope="col">Method</th>
              <th scope="col" className="money">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            {account.sessionPayments.map((payment) => (
              <tr key={payment.id}>
                <td>{formatDay(payment.postedOn)}</td>
                <td className="code">{payment.receiptNo ?? ''}</td>
                <td>{payment.method}</td>
                <td className="money">{money(payment.amountKobo)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p>Please pay into the school&apos;s bank account. Thank you.</p>
      <p className="sheet__grey">Printed on {formatMoment(new Date().toISOString())}</p>
    </article>
  );
}

/** docs/04 A5 Print list: the filters at the top, so the paper says which debtors it lists. */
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
  return (
    <article className="sheet" aria-label="Debtors list">
      <Letterhead school={school} />
      <div className="sheet__title">
        <span>Debtors</span>
        <span>{formatDay(todayIso())}</span>
      </div>
      <dl className="sheet__facts">
        <dt>Showing</dt>
        <dd>{filters}</dd>
        <dt>Students owing</dt>
        <dd>{totals.count.toLocaleString('en-NG')}</dd>
        <dt>Total owed</dt>
        <dd>{money(totals.totalKobo)}</dd>
      </dl>
      <table className="sheet__table sheet__table--small">
        <thead>
          <tr>
            <th scope="col">Student</th>
            <th scope="col">Class</th>
            <th scope="col" className="money">
              Owed
            </th>
            <th scope="col" className="money">
              Of which arrears
            </th>
            <th scope="col">Last payment</th>
            <th scope="col">Guardian phone</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.studentId}>
              <td>
                {row.name}
                {row.left && <span className="sheet__grey"> (left school)</span>}
              </td>
              <td>{row.className}</td>
              <td className="money">{money(row.owedKobo)}</td>
              <td className="money">{money(row.arrearsKobo)}</td>
              <td>{row.lastPaymentOn === null ? 'None' : formatDay(row.lastPaymentOn)}</td>
              <td>{row.guardianPhone ?? ''}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={2}>
              Total
            </th>
            <td className="money">{money(totals.totalKobo)}</td>
            <td colSpan={3} />
          </tr>
        </tfoot>
      </table>
      <p className="sheet__grey">Printed on {formatMoment(new Date().toISOString())}</p>
    </article>
  );
}

/**
 * One payslip a page (docs/04 A7, John 6 Dec 2026): pay, deductions and net pay. What the
 * school pays on top, such as the employer's pension, is shown apart in grey.
 */
export function PayslipSheet({
  slip,
  month,
  school,
}: {
  slip: RunSlip;
  month: string;
  school: School;
}) {
  const lines = (
    rows: RunSlip['earnings'],
    heading: string,
    totalLabel: string,
    totalKobo: bigint,
  ) => (
    <table className="sheet__table">
      <thead>
        <tr>
          <th scope="col">{heading}</th>
          <th scope="col" className="money">
            Amount
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((line) => (
          <tr key={line.loanId ?? line.componentId}>
            <td>{line.name}</td>
            <td className="money">{money(line.amountKobo ?? 0n)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">{totalLabel}</th>
          <td className="money">{money(totalKobo)}</td>
        </tr>
      </tfoot>
    </table>
  );
  return (
    <article className="sheet" aria-label={`Payslip for ${slip.fullName}`}>
      <Letterhead school={school} />
      <div className="sheet__title">
        <span>Payslip</span>
        <span>{monthName(month)}</span>
      </div>
      <dl className="sheet__facts">
        <dt>Staff</dt>
        <dd>{slip.fullName}</dd>
        <dt>Staff number</dt>
        <dd>{slip.staffNo}</dd>
        {slip.roleTitle && (
          <>
            <dt>Role</dt>
            <dd>{slip.roleTitle}</dd>
          </>
        )}
        {slip.daysEmployed < slip.daysInMonth && (
          <>
            <dt>Days paid</dt>
            <dd>
              {slip.daysEmployed} of {slip.daysInMonth}
            </dd>
          </>
        )}
      </dl>
      {lines(slip.earnings, 'Pay', 'Gross pay', slip.grossKobo)}
      {slip.deductions.length > 0 &&
        lines(slip.deductions, 'Deductions', 'Total deductions', slip.totalDeductionsKobo)}
      <div className="sheet__amount">
        <span>Net pay</span>
        <span className="money">{money(slip.netKobo)}</span>
      </div>
      {slip.employer.length > 0 && (
        <p className="sheet__grey">
          Paid by the school on top of this pay:{' '}
          {slip.employer.map((line) => `${line.name} ${money(line.amountKobo ?? 0n)}`).join(', ')}.
        </p>
      )}
      <p className="sheet__grey">Printed on {formatDay(todayIso())}</p>
    </article>
  );
}

/**
 * The stock count sheet (rules §13): what to count, with a blank box for what is found. What
 * the PC shows is left off, so the count is not copied from it.
 */
export function CountSheet({
  lines,
  countedOn,
  school,
}: {
  lines: readonly CountLine[];
  countedOn: string;
  school: School;
}) {
  return (
    <article className="sheet" aria-label="Stock count sheet">
      <Letterhead school={school} />
      <div className="sheet__title">
        <span>Stock count</span>
        <span>{formatDay(countedOn)}</span>
      </div>
      <table className="sheet__table count-sheet">
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col">Code</th>
            <th scope="col">Unit</th>
            <th scope="col" className="count-sheet__box">
              Counted
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.lineId}>
              <td>{line.name}</td>
              <td>{line.sku}</td>
              <td>{line.unit}</td>
              <td className="count-sheet__box" />
            </tr>
          ))}
        </tbody>
      </table>
      <p className="sheet__grey">
        Counted by: ______________________ Checked by: ______________________
      </p>
    </article>
  );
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
