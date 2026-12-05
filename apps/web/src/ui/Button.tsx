import type { LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes, Ref } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'destructive';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** docs/05 §5: one primary per screen; destructive only inside a confirmation. */
  readonly variant?: ButtonVariant;
  readonly icon?: LucideIcon;
  /** While the action runs: the button says so in words and cannot be pressed twice. */
  readonly busy?: boolean;
  readonly busyLabel?: string;
  readonly ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant = 'secondary',
  icon: Icon,
  busy = false,
  busyLabel,
  type = 'button',
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={['btn', `btn--${variant}`, className].filter(Boolean).join(' ')}
      disabled={disabled === true || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {Icon && <Icon className="icon" strokeWidth={1.5} aria-hidden />}
      {busy && busyLabel !== undefined ? busyLabel : children}
    </button>
  );
}
