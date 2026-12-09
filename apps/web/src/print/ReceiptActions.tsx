import { FileDown, Printer, Share2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LocalDb } from '../local/db.js';
import { receiptData, type ReceiptData } from '../local/receipts.js';
import { Button, useMessages } from '../ui/index.js';
import { receiptPaper } from './papers.js';
import { usePrint } from './PrintArea.js';
import { ReceiptSheet } from './sheets.js';

// After a payment is saved, and from the student's account: the accountant chooses how the
// receipt leaves the office (John, 5 Dec 2026). Nothing is printed until they ask.

const fileName = (receipt: ReceiptData) => `Receipt ${receipt.receiptNo}.pdf`;

async function makePdf(receipt: ReceiptData): Promise<File> {
  const { papersPdf } = await import('./paper-pdf.js');
  const { blob } = await papersPdf([receiptPaper(receipt)], `Receipt ${receipt.receiptNo}`);
  return new File([blob], fileName(receipt), { type: 'application/pdf' });
}

/** The Web Share API with files: Chrome and Edge on Windows have it; some browsers do not. */
export function canShareFiles(): boolean {
  if (typeof navigator.canShare !== 'function') return false;
  try {
    const probe = new File([''], 'Receipt.pdf', { type: 'application/pdf' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export function download(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  // Give the download a moment to start before the address is let go.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function ReceiptActions({
  db,
  paymentId,
  autoFocus = false,
  children,
}: {
  db: LocalDb;
  paymentId: string;
  /** Print receipt takes the cursor, so Enter prints. */
  autoFocus?: boolean;
  /** More buttons after these, such as Done. */
  children?: ReactNode;
}) {
  const { notify } = useMessages();
  const { print, area } = usePrint();
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<'pdf' | 'share' | null>(null);
  const [shareable] = useState(canShareFiles);
  const printButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let current = true;
    setFailed(false);
    receiptData(db, paymentId).then(
      (found) => {
        if (!current) return;
        setReceipt(found);
        setFailed(found === null);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [db, paymentId]);

  // The buttons wait for the receipt to load, so the cursor goes there once it has.
  useEffect(() => {
    if (autoFocus && receipt !== null) printButton.current?.focus();
  }, [autoFocus, receipt]);

  async function savePdf() {
    if (receipt === null) return;
    setBusy('pdf');
    try {
      const file = await makePdf(receipt);
      download(file);
      notify(`Saved ${file.name} to your Downloads folder.`);
    } catch {
      notify('The PDF could not be made. Print the receipt instead, or try again.', {
        tone: 'error',
      });
    } finally {
      setBusy(null);
    }
  }

  async function share() {
    if (receipt === null) return;
    setBusy('share');
    try {
      const file = await makePdf(receipt);
      await navigator.share({
        files: [file],
        title: `Receipt ${receipt.receiptNo}`,
        text: `Receipt ${receipt.receiptNo} from ${receipt.school.name}`,
      });
    } catch (error) {
      // Closing the share window is not a failure.
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        notify('The receipt could not be shared. Save it as a PDF and send that instead.', {
          tone: 'error',
        });
      }
    } finally {
      setBusy(null);
    }
  }

  if (failed) {
    return (
      <>
        <p className="field__error" role="alert">
          This receipt could not be read on this PC. Reload the page and try again.
        </p>
        <div className="dialog__actions">{children}</div>
      </>
    );
  }

  return (
    <>
      <div className="dialog__actions dialog__actions--start">
        <Button
          variant="primary"
          icon={Printer}
          ref={printButton}
          disabled={receipt === null}
          onClick={() => receipt && print(<ReceiptSheet receipt={receipt} />)}
        >
          Print receipt
        </Button>
        <Button
          variant="secondary"
          icon={FileDown}
          disabled={receipt === null}
          busy={busy === 'pdf'}
          busyLabel="Making the PDF…"
          onClick={() => void savePdf()}
        >
          Save as PDF
        </Button>
        {shareable && (
          <Button
            variant="secondary"
            icon={Share2}
            disabled={receipt === null}
            busy={busy === 'share'}
            busyLabel="Opening Share…"
            onClick={() => void share()}
          >
            Share
          </Button>
        )}
        {children}
      </div>
      {area}
    </>
  );
}
