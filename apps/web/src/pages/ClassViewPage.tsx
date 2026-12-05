import { formatBalance, formatNaira, kobo } from '@divhelp/shared';
import { Printer } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { LocalData } from '../local/browser.js';
import { classView, type ClassView } from '../local/classes.js';
import { schoolDetails } from '../local/receipts.js';
import { studentAccount, type StudentAccount } from '../local/students.js';
import { usePrint } from '../print/PrintArea.js';
import { BillSheet } from '../print/sheets.js';
import { useSession } from '../session/session.js';
import { Button, EmptyState, ErrorState, Skeleton, StatusBadge, Table } from '../ui/index.js';
import { OfficeOnly } from './StudentAccountPage.js';

// docs/04 A4: one class and all its bills. Main action: Print all bills, one bill a page.

const money = (amount: bigint) => formatNaira(kobo(amount));

export function ClassViewPage() {
  const { local } = useSession();
  if (local === null) return <OfficeOnly title="Class" />;
  return <ClassScreen local={local} />;
}

function ClassScreen({ local }: { local: LocalData }) {
  const { id = '' } = useParams();
  const { print, area } = usePrint();
  const [view, setView] = useState<ClassView | null | 'missing'>(null);
  const [failed, setFailed] = useState(false);
  const [printing, setPrinting] = useState(false);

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

  async function printAll(current: ClassView) {
    setPrinting(true);
    try {
      const school = await schoolDetails(local.db);
      const accounts: StudentAccount[] = [];
      for (const row of current.rows.filter((r) => r.billKobo !== null)) {
        const account = await studentAccount(local.db, row.studentId);
        if (account !== null) accounts.push(account);
      }
      print(
        <>
          {accounts.map((account) => (
            <BillSheet key={account.id} account={account} school={school} />
          ))}
        </>,
      );
    } finally {
      setPrinting(false);
    }
  }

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
        <Button
          variant="primary"
          icon={Printer}
          disabled={billed === 0}
          busy={printing}
          busyLabel="Getting the bills ready…"
          onClick={() => void printAll(view)}
        >
          Print all bills
        </Button>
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
              cell: (row) => (
                <span className="row">
                  <Link to={`/students/${row.studentId}`}>{row.name}</Link>
                  {row.left && <StatusBadge status="reversed">Left school</StatusBadge>}
                </span>
              ),
            },
            {
              key: 'admission',
              header: 'Admission number',
              cell: (row) => <span className="code">{row.admissionNo}</span>,
            },
            {
              key: 'bill',
              header: 'Bill',
              money: true,
              cell: (row) => (row.billKobo === null ? 'No bill yet' : money(row.billKobo)),
            },
            { key: 'paid', header: 'Paid', money: true, cell: (row) => money(row.paidKobo) },
            {
              key: 'balance',
              header: 'Balance',
              money: true,
              cell: (row) => formatBalance(kobo(row.balanceKobo)),
            },
          ]}
        />
      )}
      {area}
    </div>
  );
}
