import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from './Button.js';
import { Input } from './Field.js';

export interface DialogProps {
  readonly open: boolean;
  readonly title: string;
  /** Escape and the Cancel button both call this. */
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/**
 * A modal dialog on the browser's own <dialog>: it keeps keyboard focus inside, Escape closes
 * it, and focus goes back where it was when it closes.
 */
export function Dialog({ open, title, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {open && (
        <div className="dialog__body">
          <h2 id={titleId}>{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  );
}

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly title: string;
  /** Exactly what will happen, in plain words (ui-design-rules §3). */
  readonly children: ReactNode;
  /** Names the action: "Cancel payment", never "OK". */
  readonly confirmLabel: string;
  readonly busyLabel?: string;
  readonly destructive?: boolean;
  /** Asks for a reason first: required unless `optional` (an approval's note, docs/04 A10). */
  readonly reason?: { readonly label: string; readonly help?: string; readonly optional?: boolean };
  readonly onConfirm: (reason: string) => Promise<void> | void;
  readonly onClose: () => void;
}

export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  busyLabel,
  destructive = false,
  reason,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [text, setText] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setText('');
      setReasonError(null);
      setFailure(null);
    }
  }, [open]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (reason && !reason.optional && text.trim() === '') {
      setReasonError(`Enter ${reason.label.toLowerCase()}.`);
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await onConfirm(text.trim());
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} title={title} onClose={busy ? () => undefined : onClose}>
      <form className="stack" onSubmit={(event) => void submit(event)}>
        <div className="stack">{children}</div>
        {reason && (
          <Input
            label={reason.label}
            help={reason.help}
            error={reasonError}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setReasonError(null);
            }}
            autoFocus
          />
        )}
        {failure && (
          <p className="field__error" role="alert">
            {failure}
          </p>
        )}
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy} autoFocus={!reason}>
            Go back
          </Button>
          <Button
            type="submit"
            variant={destructive ? 'destructive' : 'primary'}
            busy={busy}
            busyLabel={busyLabel}
          >
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
