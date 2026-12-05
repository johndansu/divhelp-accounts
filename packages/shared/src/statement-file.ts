import { parseNaira, NairaParseError } from './money.js';

// Reading a bank statement the school downloaded (rules §10, docs/04 A6): CSV, or .xlsx read
// into rows by the web app. Pure, so it is tested here and works offline on the PC. Nigerian
// banks write dates day first, so a date like 03/04/2026 is 3 April, never 4 March.

/** One spreadsheet cell as the CSV reader or read-excel-file gives it. */
export type Cell = string | number | boolean | Date | null;

/** Which column holds what, counted from 0. Either debit and credit, or one amount column. */
export interface StatementColumns {
  readonly date: number | null;
  readonly narration: number | null;
  readonly reference: number | null;
  /** Money out of the account. */
  readonly debit: number | null;
  /** Money into the account. */
  readonly credit: number | null;
  /** One column for both: negative is money out, unless a type column says DR or CR. */
  readonly amount: number | null;
  /** "DR" or "CR" (or "Debit" / "Credit") beside a single amount column. */
  readonly type: number | null;
}

export type ColumnRole = keyof StatementColumns;
export const COLUMN_ROLES: readonly ColumnRole[] = [
  'date',
  'narration',
  'reference',
  'debit',
  'credit',
  'amount',
  'type',
];

export interface ReadLine {
  /** The row in the file, counted from 1 as a spreadsheet shows it. */
  readonly row: number;
  readonly postedOn: string;
  readonly narration: string;
  readonly reference: string;
  readonly direction: 'in' | 'out';
  readonly amountKobo: bigint;
}

export interface RowProblem {
  readonly row: number;
  readonly message: string;
}

const NO_COLUMNS: StatementColumns = {
  date: null,
  narration: null,
  reference: null,
  debit: null,
  credit: null,
  amount: null,
  type: null,
};

// --- CSV --------------------------------------------------------------------------------

/** Rows of a CSV file: quoted fields, doubled quotes, line breaks inside quotes, any line end. */
export function parseCsv(text: string): string[][] {
  const body = text.startsWith('﻿') ? text.slice(1) : text;
  const delimiter = guessDelimiter(body);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (quoted) {
      if (char === '"' && body[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && body[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Comma, semicolon or tab: whichever splits the first lines most evenly and most often. */
function guessDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).slice(0, 20);
  let best = ',';
  let bestCount = 0;
  for (const delimiter of [',', ';', '\t']) {
    const count = lines.reduce((total, line) => total + line.split(delimiter).length - 1, 0);
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

// --- Cells ------------------------------------------------------------------------------

export function cellText(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date) return isoFromDate(cell);
  return String(cell).trim();
}

function isoFromDate(date: Date): string {
  // read-excel-file gives dates at midnight UTC.
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function realDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || year < 1900 || year > 2999) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const whole = (text: string) => Number.parseInt(text, 10);
const fullYear = (text: string) => (text.length === 2 ? 2000 + whole(text) : whole(text));

/**
 * A statement date as yyyy-mm-dd, or null if the cell is not a date. Reads 2026-04-03,
 * 03/04/2026, 03-04-26, 03-Apr-2026, 03 APR 2026 and 3-April-26, with or without a time after.
 */
export function readStatementDate(cell: Cell | undefined): string | null {
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? null : isoFromDate(cell);
  const text = cellText(cell).toUpperCase();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(text);
  if (match !== null) {
    return realDate(
      whole(match[1] as string),
      whole(match[2] as string),
      whole(match[3] as string),
    );
  }
  match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:\s.*)?$/.exec(text);
  if (match !== null) {
    return realDate(
      fullYear(match[3] as string),
      whole(match[2] as string),
      whole(match[1] as string),
    );
  }
  match = /^(\d{1,2})[\s/.-]+([A-Z]{3,9})[\s/.,-]+(\d{4}|\d{2})(?:\s.*)?$/.exec(text);
  if (match !== null) {
    const month = MONTHS.indexOf((match[2] as string).slice(0, 3)) + 1;
    return month === 0
      ? null
      : realDate(fullYear(match[3] as string), month, whole(match[1] as string));
  }
  return null;
}

/**
 * A signed amount in kobo, or null for an empty cell. Reads "1,250.00", "-1,250.00",
 * "(1,250.00)", "₦1,250" and spreadsheet numbers. A spreadsheet number with more than two
 * decimals (1250.4999999 from a formula) is rounded half up to the kobo, once, here.
 * Throws NairaParseError with a plain message when the cell is not an amount.
 */
export function readStatementAmount(cell: Cell | undefined): bigint | null {
  let text = cellText(cell).replace(/\s+/g, '');
  if (text === '' || text === '-') return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.startsWith('-') || text.startsWith('−')) {
    negative = !negative;
    text = text.slice(1);
  }
  text = text.replace(/^₦/, '').replace(/^NGN/i, '');
  if (typeof cell === 'number' || /^\d+\.\d{3,}$/.test(text)) text = roundToKobo(text);
  const amount: bigint = parseNaira(text);
  return negative ? -amount : amount;
}

/** "1250.495" → "1250.50": half up, by digits, so no float arithmetic touches the money. */
function roundToKobo(text: string): string {
  const parts = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (parts === null) throw new NairaParseError('Enter an amount in naira, for example 45,000.');
  const fraction = (parts[2] ?? '').padEnd(3, '0');
  let kobo = BigInt(parts[1] as string) * 100n + BigInt(fraction.slice(0, 2));
  if (whole(fraction[2] as string) >= 5) kobo += 1n;
  return `${kobo / 100n}.${String(kobo % 100n).padStart(2, '0')}`;
}

// --- Columns ----------------------------------------------------------------------------

const squash = (text: string) => text.toLowerCase().replace(/[^a-z]/g, '');

// Header words used by Nigerian banks' downloads, best guess first within each role.
const HEADER_WORDS: Record<ColumnRole, readonly string[]> = {
  date: [
    'transdate',
    'transactiondate',
    'postingdate',
    'postdate',
    'trandate',
    'date',
    'valuedate',
  ],
  narration: [
    'narration',
    'narrative',
    'description',
    'details',
    'transactiondetails',
    'remarks',
    'particulars',
  ],
  reference: [
    'reference',
    'referenceno',
    'refno',
    'ref',
    'transactionref',
    'chequeno',
    'chqno',
    'docno',
    'transactionid',
  ],
  debit: [
    'debit',
    'debits',
    'debitamount',
    'withdrawal',
    'withdrawals',
    'dr',
    'moneyout',
    'paidout',
  ],
  credit: [
    'credit',
    'credits',
    'creditamount',
    'deposit',
    'deposits',
    'lodgement',
    'lodgements',
    'cr',
    'moneyin',
    'paidin',
  ],
  amount: ['amount', 'transactionamount', 'amt'],
  type: ['type', 'drcr', 'crdr', 'transactiontype', 'debitcredit'],
};

/** Guesses each column from the header row's names. Unknown columns stay null. */
export function guessColumns(header: readonly Cell[]): StatementColumns {
  const names = header.map((cell) => squash(cellText(cell)));
  const used = new Set<number>();
  const found: Record<ColumnRole, number | null> = { ...NO_COLUMNS };
  for (const role of COLUMN_ROLES) {
    for (const word of HEADER_WORDS[role]) {
      const index = names.findIndex((name, at) => name === word && !used.has(at));
      if (index !== -1) {
        found[role] = index;
        used.add(index);
        break;
      }
    }
  }
  return found;
}

/** The columns are enough to read lines: a date, a narration and the money. */
export function columnsComplete(columns: StatementColumns): boolean {
  return (
    columns.date !== null &&
    columns.narration !== null &&
    ((columns.debit !== null && columns.credit !== null) || columns.amount !== null)
  );
}

/**
 * The header row: the first of the opening rows whose names give complete columns, since
 * downloads often start with the bank's name, the account and the period. Failing that, the
 * row with the most filled cells, for the accountant to choose the columns from.
 */
export function findHeaderRow(rows: readonly (readonly Cell[])[]): {
  index: number;
  columns: StatementColumns;
} {
  const opening = rows.slice(0, 40);
  const complete = opening.findIndex((row) => columnsComplete(guessColumns(row)));
  if (complete !== -1) {
    return { index: complete, columns: guessColumns(opening[complete] as Cell[]) };
  }
  let index = 0;
  let filled = -1;
  opening.forEach((row, at) => {
    const count = row.filter((cell) => cellText(cell) !== '').length;
    if (count > filled) {
      index = at;
      filled = count;
    }
  });
  return { index, columns: guessColumns(opening[index] ?? []) };
}

/** Columns remembered by header name on this PC, found again in a new file's header. */
export function columnsByName(
  header: readonly Cell[],
  names: Partial<Record<ColumnRole, string>>,
): StatementColumns {
  const squashed = header.map((cell) => squash(cellText(cell)));
  const found: Record<ColumnRole, number | null> = { ...NO_COLUMNS };
  for (const role of COLUMN_ROLES) {
    const name = names[role];
    if (name === undefined || squash(name) === '') continue;
    const index = squashed.indexOf(squash(name));
    found[role] = index === -1 ? null : index;
  }
  return found;
}

/** The header names of the chosen columns, to remember on this PC. */
export function columnNames(
  header: readonly Cell[],
  columns: StatementColumns,
): Partial<Record<ColumnRole, string>> {
  const names: Partial<Record<ColumnRole, string>> = {};
  for (const role of COLUMN_ROLES) {
    const index = columns[role];
    if (index !== null) names[role] = cellText(header[index]);
  }
  return names;
}

// --- Lines ------------------------------------------------------------------------------

function money(
  row: readonly Cell[],
  columns: StatementColumns,
): { direction: 'in' | 'out'; amountKobo: bigint } | null {
  if (columns.debit !== null && columns.credit !== null) {
    const debit = readStatementAmount(row[columns.debit]);
    const credit = readStatementAmount(row[columns.credit]);
    const out = debit === null || debit === 0n ? null : debit < 0n ? -debit : debit;
    const into = credit === null || credit === 0n ? null : credit < 0n ? -credit : credit;
    if (out !== null && into !== null) {
      throw new NairaParseError(
        'The row has both a debit and a credit. Check this row in the file.',
      );
    }
    if (out !== null) return { direction: 'out', amountKobo: out };
    if (into !== null) return { direction: 'in', amountKobo: into };
    return null;
  }
  const amount = readStatementAmount(row[columns.amount as number]);
  if (amount === null || amount === 0n) return null;
  const type = columns.type === null ? '' : cellText(row[columns.type]).toUpperCase();
  const size = amount < 0n ? -amount : amount;
  if (type.startsWith('D')) return { direction: 'out', amountKobo: size };
  if (type.startsWith('C')) return { direction: 'in', amountKobo: size };
  return { direction: amount < 0n ? 'out' : 'in', amountKobo: size };
}

/**
 * The transaction lines below the header. Rows without a date (the bank's opening and
 * closing balance, page totals, blank rows) and rows with no money are left out quietly.
 * A dated row whose amount cannot be read is a problem the accountant sees, never a guess.
 */
export function readStatementLines(
  rows: readonly (readonly Cell[])[],
  headerIndex: number,
  columns: StatementColumns,
): { lines: ReadLine[]; problems: RowProblem[] } {
  if (!columnsComplete(columns)) {
    return {
      lines: [],
      problems: [
        { row: headerIndex + 1, message: 'Choose the date, narration and money columns.' },
      ],
    };
  }
  const lines: ReadLine[] = [];
  const problems: RowProblem[] = [];
  rows.slice(headerIndex + 1).forEach((row, at) => {
    const rowNumber = headerIndex + at + 2;
    const postedOn = readStatementDate(row[columns.date as number]);
    if (postedOn === null) return;
    try {
      const found = money(row, columns);
      if (found === null) return;
      lines.push({
        row: rowNumber,
        postedOn,
        narration: cellText(row[columns.narration as number]).replace(/\s+/g, ' '),
        reference: columns.reference === null ? '' : cellText(row[columns.reference]),
        ...found,
      });
    } catch (error) {
      if (!(error instanceof NairaParseError)) throw error;
      problems.push({ row: rowNumber, message: `The amount could not be read. ${error.message}` });
    }
  });
  return { lines, problems };
}
