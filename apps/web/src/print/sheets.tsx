import { sumKobo } from '@divhelp/accounting';
import { formatBalance, formatNaira, kobo } from '@divhelp/shared';
import { Fragment } from 'react';
import type { ReceiptData, School } from '../local/receipts.js';
import type { StudentAccount } from '../local/students.js';
import { formatDay, formatMoment, todayIso } from '../ui/dates.js';

// What goes on the paper. These are the step 07 layouts; step 15 (prompt 15, docs/10) makes
// the full templates, with the amount in words and the school's bank details.

const money = (amount: bigint) => formatNaira(kobo(amount));

function Letterhead({ school }: { school: School }) {
  return (
    <header className="sheet__head">
      <div className="sheet__school">{school.name}</div>
      {school.address && <div className="sheet__grey">{school.address}</div>}
      {school.phone && <div className="sheet__grey">{school.phone}</div>}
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
