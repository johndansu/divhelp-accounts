import type { StudentFound, StudentReadOnly } from '@divhelp/shared';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { EmptyState, ErrorState, Input, Skeleton, StatusBadge } from '../../ui/index.js';
import { formatDay } from '../../ui/dates.js';
import { BackHead, balanceWords, naira, useApi } from './common.js';
import { FigureRow } from './OverviewPage.js';

const STATUS_WORDS: Record<string, string> = {
  withdrawn: 'Left the school',
  graduated: 'Graduated',
};

/** docs/04 B4: find any student, then their account read-only. */
export function SearchPage() {
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  // Waits for a pause in typing, so a weak connection is not asked on every letter.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(typed.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const ready = query.length >= 2;
  const { data, problem, reload } = useApi<StudentFound[]>(
    ready ? `/dashboard/students?q=${encodeURIComponent(query)}` : null,
  );
  return (
    <div className="page dash">
      <div className="dash__head">
        <h1>Search</h1>
        <p className="muted">Find any student and see their account.</p>
      </div>
      <form role="search" onSubmit={(event) => event.preventDefault()}>
        <Input
          label="Name or admission number"
          type="search"
          autoComplete="off"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </form>
      {!ready ? (
        <p className="muted">Type at least two letters.</p>
      ) : problem !== null ? (
        <ErrorState title="The search could not run" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Searching" lines={3} />
      ) : data.length === 0 ? (
        <EmptyState title="No student found">
          Nobody matches “{query}”. Check the spelling, or try the admission number.
        </EmptyState>
      ) : (
        <ul className="dash__list" aria-label="Students found">
          {data.map((student) => (
            <FigureRow
              key={student.id}
              to={`/search/${student.id}`}
              label={student.name}
              detail={`${student.admissionNo} · ${student.className}${STATUS_WORDS[student.status] ? ` · ${STATUS_WORDS[student.status]}` : ''}`}
              amount={balanceWords(student.balanceKobo)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** docs/04 B4: a student's account (A2) in read-only form. */
export function StudentPage() {
  const { id = '' } = useParams();
  const { data, problem, reload } = useApi<StudentReadOnly>(`/dashboard/students/${id}`);
  const back = (
    <BackHead to="/search" back="Search" title={data?.name ?? 'Loading'} followHistory>
      {data !== null && (
        <p className="muted">
          {data.admissionNo} · {data.className}
          {STATUS_WORDS[data.status] ? ` · ${STATUS_WORDS[data.status]}` : ''}
        </p>
      )}
    </BackHead>
  );
  if (data === null) {
    return (
      <div className="page dash">
        {back}
        {problem === null ? (
          <Skeleton label="Loading the account" lines={6} />
        ) : (
          <ErrorState title="This account could not load" onRetry={reload}>
            {problem}
          </ErrorState>
        )}
      </div>
    );
  }
  return (
    <div className="page dash">
      {back}
      <p className="dash__collected">
        <span className="dash__big money">{balanceWords(data.balanceKobo)}</span>
      </p>
      {data.guardian !== null && (
        <p>
          Parent or guardian: {data.guardian.name}
          {data.guardian.phone !== null && (
            <>
              {' · '}
              <a href={`tel:${data.guardian.phone.replace(/\s/g, '')}`}>{data.guardian.phone}</a>
            </>
          )}
        </p>
      )}

      {data.term !== null && (
        <section className="dash__part" aria-labelledby="student-term">
          <h2 id="student-term">{data.term.label}</h2>
          {data.term.lines.length === 0 ? (
            <p>No bill for this term yet.</p>
          ) : (
            <ul className="dash__list">
              {data.term.lines.map((line, index) => (
                <li key={index} className="dash__row dash__row--still">
                  <span className="dash__label">
                    {line.description}
                    <span className="dash__detail">
                      Paid {naira(line.paidKobo)} of {naira(line.netKobo)}
                    </span>
                  </span>
                  <span className="dash__amount money">
                    {BigInt(line.outstandingKobo) === 0n
                      ? 'Paid'
                      : `Owes ${naira(line.outstandingKobo)}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="dash__part" aria-labelledby="student-history">
        <h2 id="student-history">History, newest first</h2>
        {data.history.length === 0 ? (
          <p>Nothing has been recorded for this student yet.</p>
        ) : (
          <ul className="dash__list">
            {data.history.map((row) => (
              <li key={row.id} className="dash__row dash__row--still">
                <span className="dash__label">
                  <span className="row">
                    {row.kind}
                    {row.reversed && <StatusBadge status="reversed">Reversed</StatusBadge>}
                  </span>
                  <span className="dash__detail">
                    {formatDay(row.postedOn)}
                    {row.receiptNo !== null && (
                      <>
                        {' · '}
                        <span className="code">{row.receiptNo}</span>
                      </>
                    )}
                    {row.detail !== '' && ` · ${row.detail}`}
                  </span>
                </span>
                <span className="dash__amount money">{naira(row.amountKobo)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
