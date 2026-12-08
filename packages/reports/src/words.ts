// The school's words for periods and methods (CLAUDE.md UI rules: "First Term", "8 Dec 2026").

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const TERM_NAMES: Readonly<Record<string, string>> = {
  first: 'First Term',
  second: 'Second Term',
  third: 'Third Term',
};

export const METHOD_WORDS: Readonly<Record<string, string>> = {
  cash: 'Cash',
  pos: 'POS',
  bank_transfer: 'Transfer',
};

/** "8 Dec 2026" */
export function dayWords(iso: string): string {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  return `${day} ${MONTHS[(month as number) - 1]} ${year}`;
}

/** "8 Dec 2026", or "1 to 30 Nov 2026" */
export function rangeWords(from: string, to: string): string {
  if (from === to) return dayWords(from);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8, 10))} to ${dayWords(to)}`;
  return `${dayWords(from)} to ${dayWords(to)}`;
}

/** "November 2026", from "2026-11" or "2026-11-01" */
export function monthWords(month: string): string {
  return `${MONTHS_LONG[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

/** "Nov 2026": a column heading. */
export function shortMonthWords(month: string): string {
  return `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

export function termLabel(name: string, sessionName: string): string {
  return `${TERM_NAMES[name] ?? name} ${sessionName}`;
}

/**
 * A stored timestamp as a Date. The office PC keeps the server's own text,
 * "2026-11-27 10:00:00.123456+00", which browsers cannot read as it stands: the space becomes
 * a T and a bare "+00" offset becomes "+00:00".
 */
function moment(stamp: string): Date {
  return new Date(
    stamp
      .trim()
      .replace(' ', 'T')
      .replace(/([+-]\d\d)$/, '$1:00'),
  );
}

/** The time in Lagos, "14:05", from a stored timestamp. */
export function lagosTime(stamp: string): string {
  const when = moment(stamp);
  if (Number.isNaN(when.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(when);
}

/** The date in Lagos, "2026-12-08", from a stored timestamp. */
export function lagosDate(stamp: string): string {
  const when = moment(stamp);
  if (Number.isNaN(when.getTime())) return stamp.slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(when);
}

export function className(name: unknown, arm: unknown): string {
  const base = name === null || name === undefined ? '' : String(name);
  return arm ? `${base} ${String(arm)}` : base;
}
