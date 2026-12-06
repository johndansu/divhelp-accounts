import { useState, type FormEvent } from 'react';
import type { LocalData } from '../../local/browser.js';
import { receiptsRecordedOn, type ReceiptData } from '../../local/receipts.js';
import { formatDay, todayIso } from '../../ui/dates.js';
import { Button, Dialog, Input } from '../../ui/index.js';

// docs/04 A6 Print receipts for a day (John, 6 Dec 2026): every receipt recorded that day,
// one a page, for the office file. It reads this PC's copy, so it works offline.

export function PrintReceiptsDialog({
  local,
  onClose,
  onPrint,
}: {
  local: LocalData;
  onClose: () => void;
  onPrint: (receipts: readonly ReceiptData[]) => void;
}) {
  const today = todayIso();
  const [day, setDay] = useState(today);
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (day === '' || day > today) {
      setProblem('Choose a day up to today.');
      return;
    }
    setBusy(true);
    try {
      const receipts = await receiptsRecordedOn(local.db, day);
      if (receipts.length === 0) {
        setProblem(`No receipts were recorded on ${formatDay(day)}. Choose another day.`);
        setBusy(false);
        return;
      }
      onPrint(receipts);
    } catch {
      setProblem('The receipts could not be read. Nothing has been lost; try again.');
      setBusy(false);
    }
  }

  return (
    <Dialog open title="Print receipts for a day" onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p>
          Every receipt recorded on the day, from all the office PCs, in receipt number order. A
          reversed payment&rsquo;s receipt prints with VOID across it.
        </p>
        <Input
          label="Day recorded"
          type="date"
          max={today}
          autoFocus
          value={day}
          error={problem}
          onChange={(event) => {
            setDay(event.target.value);
            setProblem(undefined);
          }}
        />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Getting them ready…">
            Print receipts
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
