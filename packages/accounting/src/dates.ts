/**
 * Business dates are plain calendar dates, "2026-09-08", never Date objects: a posted_on
 * date has no time or time zone, and a Date would shift it near midnight.
 * "Today" is always passed in by the caller; nothing here reads the clock.
 */

export type IsoDate = string;
/** A month as "2026-10". */
export type YearMonth = string;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const YEAR_MONTH = /^(\d{4})-(\d{2})$/;

export function parseIsoDate(text: IsoDate): { year: number; month: number; day: number } {
  const match = ISO_DATE.exec(text);
  if (!match) throw new RangeError(`"${text}" is not a date like 2026-09-08.`);
  const year = Number.parseInt(match[1] as string, 10);
  const month = Number.parseInt(match[2] as string, 10);
  const day = Number.parseInt(match[3] as string, 10);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new RangeError(`"${text}" is not a real date.`);
  }
  return { year, month, day };
}

export function parseYearMonth(text: YearMonth): { year: number; month: number } {
  const match = YEAR_MONTH.exec(text);
  if (!match) throw new RangeError(`"${text}" is not a month like 2026-10.`);
  const year = Number.parseInt(match[1] as string, 10);
  const month = Number.parseInt(match[2] as string, 10);
  if (month < 1 || month > 12) throw new RangeError(`"${text}" is not a real month.`);
  return { year, month };
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Months counted from year 0, so the number of months between two dates is a subtraction. */
export function monthIndex(date: IsoDate): number {
  const { year, month } = parseIsoDate(date);
  return year * 12 + (month - 1);
}

export function monthOf(date: IsoDate): YearMonth {
  return date.slice(0, 7);
}

/** ISO dates compare correctly as text. Both ends are included. */
export function isOnOrBetween(date: IsoDate, from: IsoDate, to: IsoDate): boolean {
  return date >= from && date <= to;
}

/** Calendar days in the month on which the staff member was employed (rules §11). */
export function daysEmployedInMonth(
  month: YearMonth,
  employedOn: IsoDate,
  leftOn: IsoDate | null,
): number {
  const { year, month: monthNumber } = parseYearMonth(month);
  const lastDay = daysInMonth(year, monthNumber);
  const first = `${month}-01`;
  const last = `${month}-${String(lastDay).padStart(2, '0')}`;

  const start = employedOn > first ? employedOn : first;
  const end = leftOn !== null && leftOn < last ? leftOn : last;
  if (start > end) return 0;
  return parseIsoDate(end).day - parseIsoDate(start).day + 1;
}

/** Whole days from one date to another: positive when `to` is later. */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  const a = parseIsoDate(from);
  const b = parseIsoDate(to);
  return Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000,
  );
}

/** The first and last day of a month: "2026-11" → "2026-11-01" and "2026-11-30". */
export function monthBounds(month: YearMonth): { first: IsoDate; last: IsoDate } {
  const { year, month: monthNumber } = parseYearMonth(month);
  return {
    first: `${month}-01`,
    last: `${month}-${String(daysInMonth(year, monthNumber)).padStart(2, '0')}`,
  };
}

/** The month before: "2026-01" → "2025-12". */
export function previousMonth(month: YearMonth): YearMonth {
  const { year, month: monthNumber } = parseYearMonth(month);
  return monthNumber === 1
    ? `${year - 1}-12`
    : `${year}-${String(monthNumber - 1).padStart(2, '0')}`;
}

/** A date some whole days later (or earlier, when negative): "2026-12-31" + 1 → "2027-01-01". */
export function addDays(date: IsoDate, days: number): IsoDate {
  const { year, month, day } = parseIsoDate(date);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** The Monday on or before a date: the start of "this week" (rules §15, John 6 Dec 2026). */
export function weekStart(date: IsoDate): IsoDate {
  const { year, month, day } = parseIsoDate(date);
  // getUTCDay: Sunday 0, Monday 1 … Saturday 6.
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

const MONTH_WORDS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** A date as the school writes it, for a refusal's words: "2026-09-01" → "1 Sep 2026". */
export function dayInWords(date: IsoDate): string {
  const { year, month, day } = parseIsoDate(date);
  return `${day} ${MONTH_WORDS[month - 1]!} ${year}`;
}
