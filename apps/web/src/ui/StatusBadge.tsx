import type { ReactNode } from 'react';

/** docs/05 §1 Status: always a word plus a colour, never colour alone. */
export type Status =
  | 'paid'
  | 'part-paid'
  | 'owing'
  | 'credit'
  | 'reversed'
  | 'left'
  | 'warning'
  | 'error'
  | 'neutral'
  | 'count';

export function StatusBadge({ status, children }: { status: Status; children: ReactNode }) {
  return <span className={`badge badge--${status}`}>{children}</span>;
}
