import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import type { LocalData } from '../../local/browser.js';
import { useSession } from '../../session/session.js';
import { OfficeOnly } from '../StudentAccountPage.js';

// Pieces both Stock & assets tabs share (docs/04 A8: Stock · Assets).

const TABS = [
  { path: '/stock', label: 'Stock' },
  { path: '/stock/assets', label: 'Assets' },
] as const;

export function StockAssetsPage({
  actions,
  children,
}: {
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const active = pathname.startsWith('/stock/assets') ? '/stock/assets' : '/stock';
  return (
    <div className="page money-page">
      <div className="page-head">
        <div className="stack money__title">
          <h1>Stock &amp; assets</h1>
        </div>
        {actions && <div className="row money__actions">{actions}</div>}
      </div>
      <nav className="tabs" aria-label="Stock and assets tabs">
        {TABS.map((tab) => (
          <Link
            key={tab.path}
            to={tab.path}
            aria-current={tab.path === active ? 'page' : undefined}
          >
            {tab.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}

/** Stock and assets are kept on the office PCs (docs/06): elsewhere the screen says so. */
export function OnOfficePc({ children }: { children: (local: LocalData) => ReactNode }) {
  const { local } = useSession();
  if (local === null) {
    return (
      <OfficeOnly
        title="Stock & assets"
        what="Stock and assets are kept on the registered office PCs, so they work without the internet. Open Stock & assets on an office PC."
      />
    );
  }
  return <>{children(local)}</>;
}

/** "120" or "-3": stock is counted in whole units. */
export const qtyText = (qty: bigint) => qty.toLocaleString('en-NG');

/** A whole number typed in a box, or what to fix. */
export function readQty(
  typed: string,
  options: { allowNegative?: boolean; allowZero?: boolean } = {},
): { qty: number } | { problem: string } {
  const text = typed.trim().replace(/,/g, '').replace('−', '-');
  if (text === '') return { problem: 'Enter a number.' };
  if (!/^-?\d+$/.test(text)) return { problem: 'Enter a whole number, like 12.' };
  const qty = Number(text);
  if (!Number.isSafeInteger(qty) || Math.abs(qty) > 1_000_000) {
    return { problem: 'Enter a number under 1,000,000.' };
  }
  if (qty < 0 && !options.allowNegative) return { problem: 'Enter a number that is 0 or more.' };
  if (qty === 0 && !options.allowZero) {
    return {
      problem: options.allowNegative ? 'Enter how many more or fewer.' : 'Enter at least 1.',
    };
  }
  return { qty };
}
