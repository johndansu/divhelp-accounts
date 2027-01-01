import { formatMoment } from '../ui/dates.js';

// Kept apart from papers.ts so the session can set it without loading every paper at start
// (the Proprietor's 200 KB budget, prompt 13).

/** Who is signed in, for "Printed on … by …". Set by the session (session.tsx). */
let printer = '';
export function setPrinter(name: string): void {
  printer = name;
}

/** "Printed on 8 Dec 2026, 14:05 by Ada Obi". */
export function printedLine(now = new Date()): string {
  const when = formatMoment(now.toISOString());
  return printer === '' ? `Printed on ${when}` : `Printed on ${when} by ${printer}`;
}
