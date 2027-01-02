import { formatBalance, formatNaira, kobo } from '@divhelp/shared';
import { FileText, Printer } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { LocalData } from '../local/browser.js';
import { classView, type ClassView } from '../local/classes.js';
import { studentSchools } from '../local/receipts.js';
import { studentAccounts } from '../local/students.js';
import { usePrintMany } from '../print/PrintArea.js';
import { BillSheet, BreakdownSheet } from '../print/sheets.js';
import { useSession } from '../session/session.js';
import { Button, EmptyState, ErrorState, Skeleton, StatusBadge, Table } from '../ui/index.js';
import { OfficeOnly } from './StudentAccountPage.js';

// docs/04 A4: one class and all its bills. Main action: Print all bills, one bill a page.
// Print breakdowns gives each family that owes what is still unpaid (John, 6 Dec 2026).

const money = (amount: bigint) => formatNaira(kobo(amount));

export function ClassViewPage() {
  const { local } = useSession();
  if (local === null) return <OfficeOnly title="Class" />;
  return <ClassScreen local={local} />;
}

function ClassScreen({ local }: { local: LocalData }) {
  const { id = '' } = useParams();
  const { area, busy, printMany } = usePrintMany();
  const [view, setView] = useState<ClassView | null | 'missing'>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setView((await classView(local.db, id)) ?? 'missing');
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [local, id]);

  useEffect(() => {
    setView(null);
    void load();
    return local.engine.onChange(() => void load());
  }, [local, load]);

  const printBills = (current: ClassView) =>
    printMany('bills', async () => {
      const ids = current.rows.filter((row) => row.billKobo !== null).map((row) => row.studentId);
      const schools = await studentSchools(local.db, ids);
      return (await studentAccounts(local.db, ids)).map((account) => (
        <BillSheet key={account.id} account={account} school={schools.get(account.id)!} />
      ));
    });

  const printBreakdowns = (current: ClassView) =>
    printMany('breakdowns', async () => {
      const ids = current.rows.filter((row) => row.balanceKobo > 0n).map((row) => row.studentId);
      const schools = await studentSchools(local.db, ids);
      return (await studentAccounts(local.db, ids)).map((account) => (
        <BreakdownSheet key={account.id} account={account} school={schools.get(account.id)!} />
      ));
    });

  if (failed) {
    return (
      <div className="page">
        <ErrorState title="This class could not be read" onRetry={() => void load()}>
          Nothing has been lost. Try again; if it keeps happening, reload the page.
        </ErrorState>
      </div>
    );
  }
  if (view === null) {
    return (
      <div className="page">
        <Skeleton label="Loading the class" lines={4} />
      </div>
    );
  }
  if (view === 'missing') {
    return (
      <div className="page">
        <EmptyState
          title="Class not found"
          action={
            <Link to="/" className="btn btn--secondary">
              Back to Students
            </Link>
          }
        >
          This class is not on this PC.
        </EmptyState>
      </div>
    );
  }

  const billed = view.rows.filter((row) => row.billKobo !== null).length;
  const owing = view.rows.filter((row) => row.balanceKobo > 0n).length;
  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <h1>{view.name}</h1>
          <p>
            {view.termLabel ?? 'No term open'} · {view.rows.length}{' '}
            {view.rows.length === 1 ? 'student' : 'students'}
          </p>
        </div>
        <div className="row">
          <Button
            icon={FileText}
            disabled={owing === 0 || busy !== null}
            busy={busy === 'breakdowns'}
            busyLabel="Getting the breakdowns ready…"
            onClick={() => void printBreakdowns(view)}
          >
            Print breakdowns
          </Button>
          <Button
            variant="primary"
            icon={Printer}
            disabled={billed === 0 || busy !== null}
            busy={busy === 'bills'}
            busyLabel="Getting the bills ready…"
            onClick={() => void printBills(view)}
          >
            Print all bills
          </Button>
        </div>
      </div>

      <dl className="class-totals" aria-label="Class totals">
        <div>
          <dt>Bills this term</dt>
          <dd>{money(view.totals.billKobo)}</dd>
        </div>
        <div>
          <dt>Paid this term</dt>
          <dd>{money(view.totals.paidKobo)}</dd>
        </div>
        <div>
          <dt>Balance</dt>
          <dd>{formatBalance(kobo(view.totals.balanceKobo))}</dd>
        </div>
        <div>
          <dt>Students owing</dt>
          <dd>
            {owing} of {view.rows.length}
          </dd>
        </div>
      </dl>

      {view.rows.length === 0 ? (
        <EmptyState title="No students in this class">
          Add a student and choose this class, or move students here in Edit details.
        </EmptyState>
      ) : (
        <Table
          caption="Students"
          rows={view.rows}
          rowKey={(row) => row.studentId}
          columns={[
            {
              key: 'name',
              header: 'Student',
              sortValue: (row) => row.name,
              cell: (row) => (
                <span className="row name-cell">
                  <Link to={`/students/${row.studentId}`}>{row.name}</Link>
                  {row.left && <StatusBadge status="left">Left school</StatusBadge>}
                </span>
              ),
            },
            {
              key: 'admission',
              header: 'Admission number',
              sortValue: (row) => row.admissionNo,
              cell: (row) => <span className="code">{row.admissionNo}</span>,
            },
            {
              key: 'bill',
              header: 'Bill',
              money: true,
              sortValue: (row) => row.billKobo,
              cell: (row) => (row.billKobo === null ? 'No bill yet' : money(row.billKobo)),
            },
            {
              key: 'paid',
              header: 'Paid',
              money: true,
              sortValue: (row) => row.paidKobo,
              cell: (row) => money(row.paidKobo),
            },
            {
              key: 'balance',
              header: 'Balance',
              money: true,
              sortValue: (row) => row.balanceKobo,
              // A status is a word plus a colour (docs/05 §1), as on the student's account.
              cell: (row) => (
                <StatusBadge
                  status={row.balanceKobo > 0n ? 'owing' : row.balanceKobo < 0n ? 'credit' : 'paid'}
                >
                  {formatBalance(kobo(row.balanceKobo))}
                </StatusBadge>
              ),
            },
          ]}
        />
      )}
      {area}
    </div>
  );
}
