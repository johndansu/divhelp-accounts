import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMessages } from '../ui/Toast.js';
import './print.css';

/**
 * Direct printing (CLAUDE.md, PDF and print): the page to print is drawn into its own area,
 * the only thing the printer sees, and the browser's print dialog opens.
 */
export function usePrint(): {
  readonly print: (page: ReactNode) => void;
  readonly area: ReactNode;
} {
  const [page, setPage] = useState<ReactNode>(null);

  useEffect(() => {
    if (page === null) return undefined;
    let cancelled = false;
    const done = () => setPage(null);
    window.addEventListener('afterprint', done, { once: true });
    // The page has been drawn; the fonts must be ready too or the print falls back to Arial,
    // and the school crests decoded or the printer gets a blank space.
    void document.fonts.ready
      .then(() =>
        Promise.all(
          [...document.querySelectorAll<HTMLImageElement>('.print-area img')].map((image) =>
            image.decode().catch(() => undefined),
          ),
        ),
      )
      .then(() => {
        if (!cancelled) window.print();
      });
    return () => {
      cancelled = true;
      window.removeEventListener('afterprint', done);
    };
  }, [page]);

  const print = useCallback((next: ReactNode) => setPage(next), []);
  const area =
    page === null ? null : createPortal(<div className="print-area">{page}</div>, document.body);
  return { print, area };
}

/**
 * Printing many sheets at once (bills for a class or the school, breakdowns, a day's
 * receipts). The sheets are read from this PC's copy first, which takes a moment for a whole
 * school, so the button that started it shows it is busy. `job` names that button.
 */
export function usePrintMany(): {
  readonly area: ReactNode;
  readonly busy: string | null;
  readonly printMany: (job: string, sheets: () => Promise<readonly ReactNode[]>) => Promise<void>;
} {
  const { print, area } = usePrint();
  const { notify } = useMessages();
  const [busy, setBusy] = useState<string | null>(null);

  const printMany = useCallback(
    async (job: string, sheets: () => Promise<readonly ReactNode[]>) => {
      setBusy(job);
      try {
        const pages = await sheets();
        if (pages.length === 0) notify('There is nothing to print.', { tone: 'error' });
        else print(<>{pages}</>);
      } catch {
        notify('The pages could not be got ready. Nothing has been lost; try again.', {
          tone: 'error',
        });
      } finally {
        setBusy(null);
      }
    },
    [print, notify],
  );
  return { area, busy, printMany };
}
