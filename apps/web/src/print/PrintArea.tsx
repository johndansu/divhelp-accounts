import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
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
    // The page has been drawn; the fonts must be ready too or the print falls back to Arial.
    void document.fonts.ready.then(() => {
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
