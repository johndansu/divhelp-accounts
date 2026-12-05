import type { ReactNode } from 'react';
import { Button } from './Button.js';

/** Says what is missing and what to do next (docs/04, Every screen must have). */
export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="state" aria-label={title}>
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </section>
  );
}

/** Says what went wrong and what to do (docs/04). Offline is not an error on office PCs. */
export function ErrorState({
  title,
  children,
  onRetry,
}: {
  title: string;
  children: ReactNode;
  onRetry?: () => void;
}) {
  return (
    <section className="state state--error" role="alert" aria-label={title}>
      <h2>{title}</h2>
      <p>{children}</p>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      )}
    </section>
  );
}

/** A still outline of the layout while it loads: never a spinner on a blank page. */
export function Skeleton({ label = 'Loading', lines = 3 }: { label?: string; lines?: number }) {
  return (
    <div className="skeleton" role="status" aria-label={label}>
      <span className="visually-hidden">{label}</span>
      <div className="skeleton__line skeleton__line--title" />
      {Array.from({ length: lines }, (_, index) => (
        <div
          key={index}
          className={
            index === lines - 1 ? 'skeleton__line skeleton__line--short' : 'skeleton__line'
          }
        />
      ))}
      <div className="skeleton__block" />
    </div>
  );
}
