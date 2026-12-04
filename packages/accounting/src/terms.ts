import { ok, refuse, type Result } from './result.js';
import type { TermStatus } from './reversals.js';

/**
 * Rules §3 and §9: only one term is open at a time. Starting a new term opens it and
 * closes the previous one in the same step.
 */
export function openTerm(
  terms: readonly { id: string; status: TermStatus }[],
  termId: string,
  options: { closeOpenTerm: boolean },
): Result<{ open: string; close: string | null }> {
  const target = terms.find((term) => term.id === termId);
  if (target?.status !== 'planned') {
    return refuse('term_not_planned', 'Only a term that has not started yet can be opened.');
  }
  const current = terms.find((term) => term.status === 'open');
  if (current && !options.closeOpenTerm) {
    return refuse('term_already_open', 'Another term is open. Close it first.');
  }
  return ok({ open: termId, close: current?.id ?? null });
}

/** Rules §3: a closed term's bills and entries are locked. Fix mistakes with a reversal. */
export function canChangeBill(termStatus: TermStatus): Result<true> {
  if (termStatus === 'closed') {
    return refuse('term_closed', 'This term is closed. Fix a mistake with a reversal instead.');
  }
  return ok(true);
}

export type StudentStatus = 'active' | 'withdrawn' | 'graduated';

/** Rules §9 step 4: bills are generated for every active student, and nobody else. */
export function studentsToBill<T extends { status: StudentStatus }>(students: readonly T[]): T[] {
  return students.filter((student) => student.status === 'active');
}
