import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../session/api.js';
import { formatDay } from '../../ui/dates.js';
import {
  Button,
  ConfirmDialog,
  count,
  EmptyState,
  ErrorState,
  Skeleton,
  useMessages,
} from '../../ui/index.js';
import { useLoad } from '../setup/common.js';
import { money, Verification, type ImportState } from '../setup/ImportSetupPage.js';

// docs/04 B2, docs/07 §8: the Proprietor reads the same report the Admin signed and confirms.
// Only then does the old system's data go live, and the importer locks.

export function ImportConfirmScreen() {
  const load = useCallback(() => api<ImportState>('/import'), []);
  const { data, problem, reload } = useLoad(load);
  const [asking, setAsking] = useState(false);
  const { notify } = useMessages();

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <Link to="/approvals" className="row muted back-link">
            <ChevronLeft className="icon" strokeWidth={1.5} aria-hidden />
            Approvals
          </Link>
          <h1>Import from the old system</h1>
        </div>
      </div>
      {problem !== null ? (
        <ErrorState title="The import could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading the import" lines={5} />
      ) : data.run?.status === 'signed_off' ? (
        <EmptyState title="The import is done">
          Confirmed
          {data.run.proprietorSignedAt
            ? ` on ${formatDay(data.run.proprietorSignedAt.slice(0, 10))}`
            : ''}
          . The students are in the app, and the importer is locked.
        </EmptyState>
      ) : data.run?.status !== 'admin_signed' || data.check === null ? (
        <EmptyState title="Nothing to confirm yet">
          An Admin brings the students across from the old system and signs. It then waits here for
          you.
        </EmptyState>
      ) : (
        <>
          <p>
            {data.run.signedBy.admin} signed this on{' '}
            {data.run.adminSignedAt
              ? formatDay(data.run.adminSignedAt.slice(0, 10))
              : 'an earlier day'}
            : {count(data.check.totals.students, 'student', 'students')}, and{' '}
            {count(data.check.totals.carried, 'discount that carries', 'discounts that carry')} on (
            {money(data.check.totals.carriedKobo)} a term). Check each class against the old system.
          </p>
          <Button variant="primary" onClick={() => setAsking(true)}>
            Confirm the import
          </Button>
          <Verification state={data} />
          {data.openTerm === false && (
            <p className="field__error" role="alert">
              No term is open, so the students cannot be placed yet. Ask an Admin to open the term
              the school starts the app in, in Setup.
            </p>
          )}
        </>
      )}
      <ConfirmDialog
        open={asking}
        title="Confirm the import?"
        confirmLabel="Confirm the import"
        busyLabel="Confirming…"
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          const moved = await api<{ students: number }>('/import/confirm', {});
          setAsking(false);
          notify(`${count(moved.students, 'student is', 'students are')} now in the app.`);
          reload();
        }}
      >
        The students and their discounts go live for everyone, and the importer locks. This cannot
        be run again; later changes are made on each student&apos;s page.
      </ConfirmDialog>
    </div>
  );
}

/** On the Approvals tab: the import, when an Admin has signed it and it waits for him. */
export function ImportWaiting() {
  const [waiting, setWaiting] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api<ImportState>('/import')
      .then((state) => {
        if (current && state.run?.status === 'admin_signed')
          setWaiting(state.run.signedBy.admin ?? 'An Admin');
      })
      // Offline or no import: nothing to show.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  if (waiting === null) return null;
  return (
    <section className="panel stack" aria-labelledby="import-waiting">
      <h2 id="import-waiting">Import from the old system</h2>
      <p>{waiting} has signed it. It waits for you to check and confirm.</p>
      <Link to="/approvals/import" className="btn btn--primary">
        Check and confirm
      </Link>
    </section>
  );
}
