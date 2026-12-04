/**
 * A refusal is an ordinary outcome the accountant can fix ("Enter a reason"), so it is
 * returned, not thrown. Thrown errors are kept for programming mistakes, such as a
 * negative quantity reaching a function that only takes positive ones.
 */
export interface Refusal {
  readonly code: string;
  /** Plain words, ready to show on screen. */
  readonly message: string;
}

export type Result<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: Refusal };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function refuse(code: string, message: string): { ok: false; refusal: Refusal } {
  return { ok: false, refusal: { code, message } };
}

export function isBlank(text: string | null | undefined): boolean {
  return text === null || text === undefined || text.trim() === '';
}
