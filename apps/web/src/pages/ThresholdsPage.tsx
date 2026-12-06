import { formatNaira, kobo, NairaParseError, parseNaira } from '@divhelp/shared';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, NoConnection, api, apiPut } from '../session/api.js';
import { Button, ErrorState, Input, Skeleton, useMessages } from '../ui/index.js';

interface Thresholds {
  readonly discountKobo: string;
  readonly stockAdjustmentKobo: string;
}

const plain = (koboText: string) => formatNaira(kobo(BigInt(koboText))).replace('₦', '');

function problemWords(error: unknown): string {
  if (error instanceof NoConnection) return 'This needs internet. Connect and try again.';
  if (error instanceof ApiError) return error.message;
  return 'Something went wrong. Try again.';
}

function read(typed: string): { kobo: bigint } | { problem: string } {
  try {
    return { kobo: parseNaira(typed) };
  } catch (error) {
    return {
      problem: error instanceof NairaParseError ? error.message : 'Enter the amount in naira.',
    };
  }
}

/**
 * Approval thresholds (docs/03 Thresholds, docs/04 A11). The Proprietor changes them from his
 * phone; Admins see them read-only in Setup (John, 6 Dec 2026).
 */
export function ThresholdsPage({ editable, head }: { editable: boolean; head: ReactNode }) {
  const { notify } = useMessages();
  const [saved, setSaved] = useState<Thresholds | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [discount, setDiscount] = useState('');
  const [stock, setStock] = useState('');
  const [errors, setErrors] = useState<{ discount?: string; stock?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setProblem(null);
    api<Thresholds>('/settings/approval-thresholds')
      .then((value) => {
        setSaved(value);
        setDiscount(plain(value.discountKobo));
        setStock(plain(value.stockAdjustmentKobo));
      })
      .catch((error: unknown) => setProblem(problemWords(error)));
  }, []);
  useEffect(load, [load]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const discountAmount = read(discount);
    const stockAmount = read(stock);
    const found = {
      ...('problem' in discountAmount ? { discount: discountAmount.problem } : {}),
      ...('problem' in stockAmount ? { stock: stockAmount.problem } : {}),
    };
    setErrors(found);
    if ('problem' in discountAmount || 'problem' in stockAmount) return;
    setBusy(true);
    try {
      const next = {
        discountKobo: discountAmount.kobo.toString(),
        stockAdjustmentKobo: stockAmount.kobo.toString(),
      };
      await apiPut('/settings/approval-thresholds', next);
      setSaved(next);
      notify('Approval thresholds saved. New requests follow them from now on.', {
        tone: 'success',
      });
    } catch (error) {
      setErrors({ form: problemWords(error) });
    } finally {
      setBusy(false);
    }
  }

  if (saved === null) {
    return (
      <div className="page">
        {head}
        {problem === null ? (
          <Skeleton label="Loading the thresholds" lines={2} />
        ) : (
          <ErrorState title="The thresholds could not load" onRetry={load}>
            {problem}
          </ErrorState>
        )}
      </div>
    );
  }

  if (!editable) {
    return (
      <div className="page">
        {head}
        <dl className="thresholds">
          <div>
            <dt>A discount needs the Proprietor’s approval above</dt>
            <dd className="money">{formatNaira(kobo(BigInt(saved.discountKobo)))}</dd>
          </div>
          <div>
            <dt>A stock adjustment needs approval above</dt>
            <dd className="money">{formatNaira(kobo(BigInt(saved.stockAdjustmentKobo)))}</dd>
          </div>
        </dl>
        <p className="muted">
          A one-off waiver always needs approval. Only the Proprietor changes these, from his phone.
        </p>
      </div>
    );
  }

  return (
    <div className="page">
      {head}
      <form className="stack thresholds-form" onSubmit={(event) => void save(event)} noValidate>
        <Input
          label="Discounts above this need your approval (₦)"
          help="On one bill. A one-off waiver always needs your approval."
          inputMode="decimal"
          value={discount}
          error={errors.discount ?? null}
          onChange={(event) => setDiscount(event.target.value)}
        />
        <Input
          label="Stock adjustments above this need your approval (₦)"
          help="The value of the change, or of one line of a stock count."
          inputMode="decimal"
          value={stock}
          error={errors.stock ?? null}
          onChange={(event) => setStock(event.target.value)}
        />
        {errors.form !== undefined && (
          <p className="field__error" role="alert">
            {errors.form}
          </p>
        )}
        <div className="row">
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Save thresholds
          </Button>
        </div>
      </form>
      <p className="muted">
        Reversals, refunds, write-offs, asset disposals and payroll always need approval, whatever
        the amount.
      </p>
    </div>
  );
}
