import { formatNaira, kobo } from '@divhelp/shared';
import { useCallback, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { presentPlan } from '@divhelp/reports';
import type { LocalData } from '../../local/browser.js';
import { localFeeClasses, localTermsSetup, planOnPc } from '../../local/terms.js';
import { api, NoConnection } from '../../session/api.js';
import { useSession } from '../../session/session.js';
import { formatDay } from '../../ui/dates.js';
import { Button, EmptyState, ErrorState, Skeleton, Table, useMessages } from '../../ui/index.js';
import { DatesDialog } from './TermsSetupPage.js';
import { FormProblem, problemText, SetupHead, termTitle, useLoad, type TermRow } from './common.js';

// Rules §9, one step at a time: dates, fee amounts, promotion (First Term only), the bills
// and their expected total, then confirm. Closing the previous term is the last step, and the
// server refuses it if any figure differs from what the Admin reviewed here. With no internet,
// an office PC works the same plan out from its own copy and starts the term there; the server
// checks it again when the PC syncs (John, 7 Dec 2026; docs/06 §3).

interface Preview {
  readonly closes: { readonly id: string } | null;
  readonly promotion: {
    readonly moving: number;
    readonly graduating: number;
    /** Pupils moving up into the College get College numbers (John, 7 Dec 2026). */
    readonly newNumbers: {
      readonly count: number;
      readonly first: string;
      readonly last: string;
    } | null;
  };
  readonly classesWithoutFees: readonly string[];
  /** Optional items carried on from the closing term (rules §4, John, 1 Jan 2027). */
  readonly signUps?: {
    readonly carried: number;
    readonly notCarried: readonly {
      readonly name: string;
      readonly className: string;
      readonly itemName: string;
    }[];
  };
  readonly byClass: readonly {
    readonly classId: string;
    readonly className: string;
    readonly students: number;
    readonly totalKobo: string;
  }[];
  readonly alreadyBilled: number;
  readonly billCount: number;
  readonly expectedTotalKobo: string;
}

type Step = 'dates' | 'fees' | 'promotion' | 'bills' | 'confirm';

const STEP_WORDS: Record<Step, string> = {
  dates: 'Dates',
  fees: 'Fee amounts',
  promotion: 'Move students up',
  bills: 'Bills',
  confirm: 'Confirm',
};

const money = (amount: string) => formatNaira(kobo(BigInt(amount)));
const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString('en-NG')} ${count === 1 ? one : many}`;

export function StartTermPage() {
  const { id = '' } = useParams();
  const { local } = useSession();
  const [offline, setOffline] = useState(false);
  const load = useCallback(async (): Promise<[TermRow[], { classId: string }[]]> => {
    try {
      const found = await Promise.all([
        api<TermRow[]>('/terms'),
        api<{ classId: string }[]>(`/terms/${id}/fee-amounts`),
      ]);
      setOffline(false);
      return found;
    } catch (error) {
      if (!(error instanceof NoConnection) || local === null) throw error;
      const [copy, fees] = await Promise.all([
        localTermsSetup(local.db),
        localFeeClasses(local.db, id),
      ]);
      setOffline(true);
      return [copy.terms, fees];
    }
  }, [id, local]);
  const { data, problem, reload } = useLoad(load);

  if (problem !== null) {
    return (
      <div className="page">
        <ErrorState title="This term could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      </div>
    );
  }
  if (data === null) {
    return (
      <div className="page">
        <Skeleton label="Loading the term" lines={4} />
      </div>
    );
  }
  const term = data[0].find((row) => row.id === id);
  if (term?.status !== 'planned') {
    return (
      <div className="page">
        <EmptyState
          title={term === undefined ? 'Term not found' : `${termTitle(term)} has already started`}
          action={
            <Link to="/setup/terms" className="btn btn--secondary">
              Back to Sessions and terms
            </Link>
          }
        >
          Only a term that has not started can be started.
        </EmptyState>
      </div>
    );
  }
  const previous = data[0].find((row) => row.status === 'open') ?? null;
  return (
    <Wizard
      term={term}
      previous={previous}
      classesWithAmounts={new Set(data[1].map((row) => row.classId)).size}
      reload={reload}
      local={offline ? local : null}
    />
  );
}

function Wizard({
  term,
  previous,
  classesWithAmounts,
  reload,
  local,
}: {
  term: TermRow;
  previous: TermRow | null;
  classesWithAmounts: number;
  reload: () => void;
  /** Set when the server is out of reach: the PC plans and starts the term itself. */
  local: LocalData | null;
}) {
  const offline = local !== null;
  const steps: Step[] =
    term.name === 'first'
      ? ['dates', 'fees', 'promotion', 'bills', 'confirm']
      : ['dates', 'fees', 'bills', 'confirm'];
  const [step, setStep] = useState<Step>('dates');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [changingDates, setChangingDates] = useState(false);
  const { notify } = useMessages();
  const navigate = useNavigate();
  const title = termTitle(term);

  // The figures are read again each time the Admin moves forward, so a fee change made in
  // another tab shows before they confirm.
  async function goTo(next: Step) {
    setProblem(null);
    if (next === 'dates' || next === 'fees') {
      setStep(next);
      return;
    }
    setBusy(true);
    try {
      setPreview(
        local === null
          ? await api<Preview>(`/terms/${term.id}/start-preview`)
          : presentPlan(await planOnPc(local.db, term.id)),
      );
      setStep(next);
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  }

  const index = steps.indexOf(step);
  const after = steps[index + 1];
  const before = steps[index - 1];

  async function copyFees() {
    setProblem(null);
    setBusy(true);
    try {
      const copied = await api<{ sourceTermId: string | null; copied: number }>(
        `/terms/${term.id}/copy-fees`,
        {},
      );
      notify(
        copied.sourceTermId === null
          ? 'There is no earlier term to copy from. Enter the amounts in Fee items and amounts.'
          : `${plural(copied.copied, 'amount', 'amounts')} copied.`,
      );
      reload();
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  }

  async function start(confirmed: Preview) {
    setProblem(null);
    setBusy(true);
    try {
      if (local !== null) {
        await local.startTerm(term.id, {
          expectedTotalKobo: confirmed.expectedTotalKobo,
          billCount: confirmed.billCount,
        });
        notify(
          `${title} has started on this PC. ${plural(confirmed.billCount, 'bill', 'bills')} made. The server checks it when this PC syncs.`,
          { follow: true },
        );
        void navigate('/setup/terms');
        return;
      }
      await api(`/terms/${term.id}/start`, {
        expectedTotalKobo: confirmed.expectedTotalKobo,
        billCount: confirmed.billCount,
        closesTermId: confirmed.closes?.id ?? null,
      });
      notify(`${title} has started. ${plural(confirmed.billCount, 'bill', 'bills')} made.`, {
        follow: true,
      });
      void navigate('/setup/terms');
    } catch (error) {
      setBusy(false);
      setProblem(problemText(error));
    }
  }

  const missingFees = preview?.classesWithoutFees ?? [];
  return (
    <div className="page">
      <SetupHead
        title={`Start ${title}`}
        intro="Check each step. Nothing changes until you confirm at the end."
      />
      {offline && (
        <p className="notice">
          No internet: {title} starts on this PC now, from its own copy, and on the server when this
          PC syncs. If other PCs changed students, fees or discounts meanwhile, the server&rsquo;s
          figures are kept and this PC shows them.
        </p>
      )}
      <ol className="steps" aria-label="Steps">
        {steps.map((name, at) => (
          <li key={name} aria-current={name === step ? 'step' : undefined}>
            {at + 1}. {STEP_WORDS[name]}
          </li>
        ))}
      </ol>

      <section className="wizard" aria-labelledby="step-head">
        <h2 id="step-head">{STEP_WORDS[step]}</h2>

        {step === 'dates' && (
          <>
            <p>
              {title} runs from <strong>{formatDay(term.startsOn)}</strong> to{' '}
              <strong>{formatDay(term.endsOn)}</strong>. Its bills are dated the first day.
            </p>
            <div className="row">
              {offline ? (
                <p className="muted">Changing the dates needs internet.</p>
              ) : (
                <Button onClick={() => setChangingDates(true)}>Change dates</Button>
              )}
            </div>
          </>
        )}

        {step === 'fees' && (
          <>
            <p>
              {classesWithAmounts === 0
                ? `No fee amounts are set for ${title} yet.`
                : `Fee amounts are set for ${plural(classesWithAmounts, 'class', 'classes')}.`}{' '}
              Copy last term's amounts, then change any that went up or down.
            </p>
            {offline ? (
              <p className="muted">
                Copying and changing fee amounts needs internet. A class with no amounts cannot be
                billed.
              </p>
            ) : (
              <>
                <div className="row">
                  <Button busy={busy} busyLabel="Copying…" onClick={() => void copyFees()}>
                    Copy last term's amounts
                  </Button>
                  <Link to={`/setup/fees?term=${term.id}`} className="btn btn--secondary">
                    Change amounts
                  </Link>
                </div>
                <p className="muted">Amounts already set are kept when you copy.</p>
              </>
            )}
          </>
        )}

        {step === 'promotion' && preview !== null && (
          <p>
            {plural(preview.promotion.moving, 'student moves', 'students move')} up to the next
            class.{' '}
            {preview.promotion.graduating > 0 &&
              `${plural(preview.promotion.graduating, 'student', 'students')} in the final class will be marked graduated and leave the school roll. `}
            {newNumbers(preview)}
            This happens when you confirm, using the order in Classes and promotion order.
          </p>
        )}

        {step === 'bills' && preview !== null && (
          <>
            {missingFees.length > 0 && (
              <div className="notice" role="alert">
                <p>
                  {missingFees.join(', ')} {missingFees.length === 1 ? 'has' : 'have'} no fee
                  amounts. Set them in{' '}
                  <Link to={`/setup/fees?term=${term.id}`}>Fee items and amounts</Link> first.
                </p>
              </div>
            )}
            <Table
              caption={`Bills for ${title} by class`}
              hideCaption
              rows={preview.byClass}
              rowKey={(row) => row.classId}
              empty="No active students to bill."
              columns={[
                { key: 'class', header: 'Class', cell: (row) => row.className },
                { key: 'students', header: 'Students', money: true, cell: (row) => row.students },
                {
                  key: 'total',
                  header: 'Bills total',
                  money: true,
                  cell: (row) => money(row.totalKobo),
                },
              ]}
            />
            <dl className="class-totals" aria-label="Expected total">
              <div>
                <dt>Bills</dt>
                <dd>{preview.billCount.toLocaleString('en-NG')}</dd>
              </div>
              <div>
                <dt>Expected total</dt>
                <dd>{money(preview.expectedTotalKobo)}</dd>
              </div>
            </dl>
            {preview.alreadyBilled > 0 && (
              <p className="muted">
                Includes {plural(preview.alreadyBilled, 'bill', 'bills')} already made for this
                term.
              </p>
            )}
            <SignUpsCarried preview={preview} />
            <p className="muted">
              Old balances are not copied: each student's balance carries on from their account.
            </p>
          </>
        )}

        {step === 'confirm' && preview !== null && (
          <div className="stack">
            <p>When you confirm:</p>
            <ul>
              {term.name === 'first' && (
                <li>
                  {plural(preview.promotion.moving, 'student moves', 'students move')} up a class
                  {preview.promotion.graduating > 0 &&
                    ` and ${plural(preview.promotion.graduating, 'student is', 'students are')} marked graduated`}
                  .
                </li>
              )}
              {term.name === 'first' && preview.promotion.newNumbers !== null && (
                <li>{newNumbers(preview)}</li>
              )}
              {(preview.signUps?.carried ?? 0) > 0 && (
                <li>
                  {plural(
                    preview.signUps!.carried,
                    'optional item sign-up carries',
                    'optional item sign-ups carry',
                  )}{' '}
                  on to {title}.
                </li>
              )}
              <li>
                {plural(preview.billCount, 'bill', 'bills')} totalling{' '}
                {money(preview.expectedTotalKobo)} are made for {title}.
              </li>
              <li>{title} opens for payments.</li>
            </ul>
            {previous !== null && (
              <div className="notice" role="note">
                <p>
                  <strong>{termTitle(previous)} will be closed and locked.</strong> Its bills can no
                  longer be changed. A mistake in it is fixed with a reversal.
                </p>
              </div>
            )}
          </div>
        )}

        <FormProblem text={problem} />

        <div className="row">
          {before !== undefined && (
            <Button disabled={busy} onClick={() => void goTo(before)}>
              Back
            </Button>
          )}
          {after !== undefined ? (
            <Button
              variant="primary"
              busy={busy && step !== 'fees'}
              busyLabel="Working out the bills…"
              disabled={(step === 'bills' && missingFees.length > 0) || (busy && step === 'fees')}
              onClick={() => void goTo(after)}
            >
              Continue
            </Button>
          ) : (
            preview !== null && (
              <Button
                variant="primary"
                busy={busy}
                busyLabel="Starting the term…"
                onClick={() => void start(preview)}
              >
                {previous === null
                  ? `Start ${title}`
                  : `Start ${title} and close ${termTitle(previous)}`}
              </Button>
            )
          )}
        </div>
      </section>

      {changingDates && (
        <DatesDialog
          term={term}
          onClose={() => setChangingDates(false)}
          onSaved={(message) => {
            setChangingDates(false);
            notify(message);
            reload();
          }}
        />
      )}
    </div>
  );
}

/** "20 students moving up to the College get new numbers, DHC/2027/3834 to DHC/2027/3853." */
/**
 * Rules §4: sign-ups for items that carry on (the bus) are copied to the new term. One whose
 * new class has no amount for the item is not, and the Admin sees who.
 */
function SignUpsCarried({ preview }: { preview: Preview }) {
  const signUps = preview.signUps;
  if (signUps === undefined || (signUps.carried === 0 && signUps.notCarried.length === 0)) {
    return null;
  }
  return (
    <div className="stack">
      {signUps.carried > 0 && (
        <p>
          {plural(signUps.carried, 'optional item sign-up carries', 'optional item sign-ups carry')}{' '}
          on from last term, at this term&rsquo;s amounts. They are in the totals above.
        </p>
      )}
      {signUps.notCarried.length > 0 && (
        <div className="notice" role="note">
          <p>
            {plural(signUps.notCarried.length, 'sign-up does', 'sign-ups do')} not carry on, because
            the class has no amount for the item this term:
          </p>
          <ul>
            {signUps.notCarried.map((item, index) => (
              <li key={`${index}|${item.itemName}`}>
                {item.name}, {item.className}: {item.itemName}
              </li>
            ))}
          </ul>
          <p>
            To carry them on, set the amount in <Link to="/setup/fees">Fee items and amounts</Link>{' '}
            before you confirm.
          </p>
        </div>
      )}
    </div>
  );
}

function newNumbers(preview: Preview): string {
  const given = preview.promotion.newNumbers;
  if (given === null) return '';
  const range = given.count === 1 ? given.first : `${given.first} to ${given.last}`;
  return `${plural(given.count, 'student moving up to the College gets a new number', 'students moving up to the College get new numbers')}, ${range}. Their old numbers still find them. `;
}
