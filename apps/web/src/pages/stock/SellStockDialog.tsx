import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { LocalData } from '../../local/browser.js';
import { stockItems, type StockItemRow } from '../../local/stock.js';
import { todayIso } from '../../ui/dates.js';
import { Button, Dialog, Input, Select } from '../../ui/index.js';
import { naira } from '../money/common.js';
import { enterSaves, focusFirstProblem, type Problems } from '../salaries/common.js';
import { FormProblem, problemText } from '../setup/common.js';
import { qtyText, readQty } from './common.js';

// docs/04 A2 More, "Sell stock item" (rules §13): the charge goes on the student's account,
// and on this term's bill when there is one; then Record payment is offered.

export function SellStockDialog({
  local,
  studentId,
  studentName,
  onClose,
  onSaved,
  onRecordPayment,
}: {
  local: LocalData;
  studentId: string;
  studentName: string;
  onClose: () => void;
  /** The sale is saved: the account reloads behind the dialog. */
  onSaved: () => void;
  onRecordPayment: () => void;
}) {
  const [items, setItems] = useState<readonly StockItemRow[] | null>(null);
  const [itemId, setItemId] = useState('');
  const [qty, setQty] = useState('1');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const [sold, setSold] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const done = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let live = true;
    stockItems(local.db)
      .then((rows) => live && setItems(rows))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [local]);

  useEffect(() => {
    if (sold !== null) done.current?.focus();
  }, [sold]);

  const item = items?.find((row) => row.id === itemId);
  const count = readQty(qty);
  const chargeKobo =
    item !== undefined && 'qty' in count ? item.sellingPriceKobo * BigInt(count.qty) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (item === undefined) found.item = 'Choose the item.';
    if ('problem' in count) found.qty = count.problem;
    else if (item !== undefined && BigInt(count.qty) > item.qtyOnHand) {
      found.qty = `There are only ${qtyText(item.qtyOnHand < 0n ? 0n : item.qtyOnHand)} of ${item.name} on hand. Stock can never go below zero.`;
    }
    setProblems(found);
    if (Object.keys(found).length > 0 || item === undefined || 'problem' in count) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      const sale = await local.sellStock({
        itemId: item.id,
        studentId,
        qty: count.qty,
        postedOn: todayIso(),
      });
      setBusy(false);
      setSold(
        `${count.qty.toLocaleString('en-NG')} ${sale.itemName} sold to ${studentName}. ${naira(sale.chargeKobo)} is on their account.`,
      );
      onSaved();
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title="Sell stock item" onClose={onClose}>
      {sold !== null ? (
        <div className="stack">
          <p role="status">{sold}</p>
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose}>
              Done
            </Button>
            <Button ref={done} variant="primary" onClick={onRecordPayment}>
              Record payment
            </Button>
          </div>
        </div>
      ) : items === null ? (
        <p role="status">Loading the stock items…</p>
      ) : items.length === 0 ? (
        <div className="stack">
          <p>No stock items are set up yet. An Admin adds them in Setup, Stock items.</p>
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose} autoFocus>
              Close
            </Button>
          </div>
        </div>
      ) : (
        <form
          ref={form}
          className="stack"
          noValidate
          onSubmit={(event) => void submit(event)}
          onKeyDown={enterSaves}
        >
          <Select
            label="Item"
            value={itemId}
            error={problems.item}
            options={[
              { value: '', label: 'Choose the item' },
              ...items.map((row) => ({
                value: row.id,
                label: `${row.name}, ${naira(row.sellingPriceKobo)} (${qtyText(row.qtyOnHand)} on hand)`,
              })),
            ]}
            onChange={(event) => setItemId(event.target.value)}
            autoFocus
          />
          <Input
            label="Quantity"
            inputMode="numeric"
            value={qty}
            error={problems.qty}
            onChange={(event) => setQty(event.target.value)}
            autoComplete="off"
          />
          {chargeKobo !== null && (
            <p className="notice" role="status">
              Adds {naira(chargeKobo)} to {studentName}&rsquo;s account, and to this term&rsquo;s
              bill if they have one.
            </p>
          )}
          <FormProblem text={problems.form} />
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
              Sell
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
