import { canStart } from '@divhelp/shared';
import { ChevronLeft, Printer } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import type { LocalData } from '../../local/browser.js';
import { schoolDetails } from '../../local/receipts.js';
import {
  countDifferences,
  openStockCount,
  type CountDifference,
  type OpenCount,
} from '../../local/stock.js';
import { usePrint } from '../../print/PrintArea.js';
import { CountSheet } from '../../print/sheets.js';
import { useSession } from '../../session/session.js';
import { formatDay, todayIso } from '../../ui/dates.js';
import {
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Skeleton,
  StatusBadge,
  Table,
  useMessages,
  type Column,
} from '../../ui/index.js';
import { naira, useLocalRead } from '../money/common.js';
import { FormProblem, problemText } from '../setup/common.js';
import { OnOfficePc, qtyText, readQty } from './common.js';

// Rules §13 stock count: print a count sheet, enter what was found, review the differences,
// then post them. Small ones are adjusted at once; a line worth more than the approval
// threshold waits for an Admin, or the Proprietor if an Admin posted (John, 6 Dec 2026).

export function StockCountPage() {
  return <OnOfficePc>{(local) => <Count local={local} />}</OnOfficePc>;
}

function Count({ local }: { local: LocalData }) {
  const { person } = useSession();
  const { notify } = useMessages();
  const navigate = useNavigate();
  const { print, area } = usePrint();
  const read = useCallback(async () => {
    const [count, school] = await Promise.all([openStockCount(local.db), schoolDetails(local.db)]);
    return { count, school };
  }, [local]);
  const { loaded, reload } = useLocalRead(local, read);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [form, setForm] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'review' | null>(null);
  const [review, setReview] = useState<{ count: OpenCount; rows: CountDifference[] } | null>(null);
  const count = loaded.state === 'ready' ? loaded.data.count : null;
  const countId = count?.id ?? null;

  // What was saved before shows in the boxes; what is being typed is kept over a sync.
  useEffect(() => {
    if (count === null) return;
    setTyped((current) => {
      const next: Record<string, string> = {};
      for (const line of count.lines) {
        next[line.lineId] =
          current[line.lineId] ?? (line.countedQty === null ? '' : line.countedQty.toString());
      }
      return next;
    });
    // Only a different count resets the boxes, not every sync.
  }, [countId]);

  if (!canStart(person?.role ?? 'accountant', 'stock.count')) {
    return (
      <div className="page">
        <EmptyState title="Stock count">Only accountants and Admins run a stock count.</EmptyState>
      </div>
    );
  }

  /** Every box read: the numbers to save, or the problems to fix. */
  function readBoxes(current: OpenCount) {
    const found: Record<string, string> = {};
    const lines: { lineId: string; countedQty: number | null }[] = [];
    for (const line of current.lines) {
      const text = (typed[line.lineId] ?? '').trim();
      if (text === '') {
        lines.push({ lineId: line.lineId, countedQty: null });
        continue;
      }
      const read = readQty(text, { allowZero: true });
      if ('problem' in read) found[line.lineId] = read.problem;
      else lines.push({ lineId: line.lineId, countedQty: read.qty });
    }
    return { found, lines };
  }

  async function save(current: OpenCount): Promise<boolean> {
    const { found, lines } = readBoxes(current);
    setProblems(found);
    setForm(null);
    if (Object.keys(found).length > 0) {
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('.count-table [aria-invalid="true"]')?.focus(),
      );
      return false;
    }
    await local.saveStockCount(current.id, lines);
    return true;
  }

  async function onSave(event: FormEvent) {
    event.preventDefault();
    if (count === null || busy !== null) return;
    setBusy('save');
    try {
      if (await save(count)) notify('Counts saved.');
    } catch (error) {
      setForm(problemText(error));
    } finally {
      setBusy(null);
    }
  }

  async function onReview() {
    if (count === null || busy !== null) return;
    setBusy('review');
    try {
      if (await save(count)) {
        const fresh = await openStockCount(local.db);
        if (fresh !== null)
          setReview({ count: fresh, rows: await countDifferences(local.db, fresh) });
      }
    } catch (error) {
      setForm(problemText(error));
    } finally {
      setBusy(null);
    }
  }

  const back = (
    <Link to="/stock" className="row muted back-link">
      <ChevronLeft className="icon" strokeWidth={1.5} aria-hidden />
      Stock
    </Link>
  );

  if (loaded.state === 'loading') {
    return (
      <div className="page">
        <Skeleton label="Loading the stock count" lines={6} />
      </div>
    );
  }
  if (loaded.state === 'failed') {
    return (
      <div className="page">
        <ErrorState title="The stock count could not be shown">
          This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
          Admin.
        </ErrorState>
      </div>
    );
  }
  if (count === null) {
    return (
      <div className="page">
        <div className="page-head">
          <div className="stack">
            {back}
            <h1>Stock count</h1>
          </div>
        </div>
        <EmptyState
          title="No stock count is open"
          action={
            <Link to="/stock" className="btn btn--secondary">
              Go to Stock
            </Link>
          }
        >
          Start a stock count from the Stock tab. It lists every item to count.
        </EmptyState>
      </div>
    );
  }

  const { school } = loaded.data;
  const counted = count.lines.filter((line) => (typed[line.lineId] ?? '').trim() !== '').length;
  const columns: Column<OpenCount['lines'][number]>[] = [
    {
      key: 'item',
      header: 'Item',
      cell: (line) => (
        <span className="money__narration">
          <span id={`count-${line.lineId}`}>{line.name}</span>
          <span className="muted">
            <span className="code">{line.sku}</span>
            {line.category && ` · ${line.category}`}
          </span>
        </span>
      ),
    },
    {
      key: 'system',
      header: 'On this PC at the start',
      money: true,
      cell: (line) => `${qtyText(line.systemQty)} ${line.unit}`,
    },
    {
      key: 'counted',
      header: 'Counted',
      money: true,
      cell: (line) => (
        <span className="count-box">
          <input
            className="field__control count-box__input"
            inputMode="numeric"
            autoComplete="off"
            aria-labelledby={`count-head count-${line.lineId}`}
            aria-invalid={problems[line.lineId] ? true : undefined}
            aria-describedby={problems[line.lineId] ? `count-error-${line.lineId}` : undefined}
            value={typed[line.lineId] ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              setTyped((current) => ({ ...current, [line.lineId]: value }));
              setProblems((current) => {
                const rest = { ...current };
                delete rest[line.lineId];
                return rest;
              });
            }}
          />
          {problems[line.lineId] && (
            <span id={`count-error-${line.lineId}`} className="field__error">
              {problems[line.lineId]}
            </span>
          )}
        </span>
      ),
    },
  ];

  return (
    <div className="page money-page">
      <div className="page-head">
        <div className="stack money__title">
          {back}
          <h1>Stock count, {formatDay(count.countedOn)}</h1>
          <p>
            Count each item on the shelf and enter the number found. {counted} of{' '}
            {count.lines.length} counted. An empty box is left as it is when the count is posted.
          </p>
        </div>
        <div className="row money__actions">
          <Button
            variant="secondary"
            icon={Printer}
            onClick={() =>
              print(<CountSheet lines={count.lines} countedOn={count.countedOn} school={school} />)
            }
          >
            Print count sheet
          </Button>
          <Button
            variant="primary"
            busy={busy === 'review'}
            busyLabel="Checking…"
            onClick={() => void onReview()}
          >
            Review and post
          </Button>
        </div>
      </div>
      <form className="stack count-table" noValidate onSubmit={(event) => void onSave(event)}>
        <span id="count-head" className="visually-hidden">
          Counted
        </span>
        <Table
          caption="Items to count, by category"
          hideCaption
          columns={columns}
          rows={count.lines}
          rowKey={(line) => line.lineId}
          dense
        />
        <FormProblem text={form} />
        <div className="row">
          <Button type="submit" variant="secondary" busy={busy === 'save'} busyLabel="Saving…">
            Save counts
          </Button>
          <span className="muted">Enter saves. Counts are kept on this PC until posted.</span>
        </div>
      </form>
      {review !== null && (
        <ReviewDialog
          local={local}
          count={review.count}
          rows={review.rows}
          onClose={() => setReview(null)}
          onPosted={(message) => {
            setReview(null);
            // It goes with the move back to Stock, or the change of screen could clear it.
            notify(message, { follow: true });
            reload();
            void navigate('/stock');
          }}
        />
      )}
      {area}
    </div>
  );
}

function ReviewDialog({
  local,
  count,
  rows,
  onClose,
  onPosted,
}: {
  local: LocalData;
  count: OpenCount;
  rows: readonly CountDifference[];
  onClose: () => void;
  onPosted: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const notCounted = count.lines.filter((line) => line.countedQty === null).length;
  const waiting = rows.filter((row) => row.needsApproval).length;

  async function post() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await local.postStockCount(count.id, todayIso());
      const parts = [
        result.adjusted === 0 && result.waiting === 0
          ? 'Stock count posted. Everything matched.'
          : `Stock count posted. ${result.adjusted} adjusted.`,
      ];
      if (result.waiting > 0) parts.push(`${result.waiting} wait for approval.`);
      onPosted(parts.join(' '));
    } catch (error) {
      setBusy(false);
      setProblem(problemText(error));
    }
  }

  const columns: Column<CountDifference>[] = [
    { key: 'item', header: 'Item', cell: (row) => row.line.name },
    {
      key: 'change',
      header: 'Difference',
      money: true,
      cell: (row) => (row.qtyChange > 0n ? `+${qtyText(row.qtyChange)}` : qtyText(row.qtyChange)),
    },
    { key: 'value', header: 'Worth', money: true, cell: (row) => naira(row.valueKobo) },
    {
      key: 'what',
      header: 'When posted',
      cell: (row) =>
        row.needsApproval ? (
          <StatusBadge status="warning">Waits for approval</StatusBadge>
        ) : (
          'Adjusted at once'
        ),
    },
  ];

  return (
    <Dialog open title="Review and post the count" onClose={onClose}>
      <div className="stack">
        {rows.length === 0 ? (
          <p>Every item counted matches what this PC shows. Posting closes the count.</p>
        ) : (
          <>
            <p>
              Posting changes the stock by these differences.
              {waiting > 0 &&
                ' A difference worth more than the approval threshold waits for an Admin, or the Proprietor if an Admin posts.'}
            </p>
            <Table
              caption="Differences found"
              hideCaption
              columns={columns}
              rows={rows}
              rowKey={(row) => row.line.lineId}
              dense
            />
          </>
        )}
        {notCounted > 0 && (
          <p className="muted">
            {notCounted} {notCounted === 1 ? 'item was' : 'items were'} not counted and stay as they
            are.
          </p>
        )}
        <FormProblem text={problem} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Back to the count
          </Button>
          <Button variant="primary" busy={busy} busyLabel="Posting…" onClick={() => void post()}>
            Post count
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
