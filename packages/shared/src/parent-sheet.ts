import { nameCase } from './import.js';
import { STUDENT_SHEET_MAX_ROWS, type SheetProblem } from './student-sheet.js';
import { studentDetails } from './students.js';

/**
 * Parent details from a sheet (docs/04 A1, John, 2 Jan 2027). The old system has no parents'
 * names or phone numbers, so imported students come in without them. The app gives a list of
 * those students; the office fills in what it has and brings it back. Rows are matched by
 * admission number and checked as Edit details checks the parent fields. A row left empty is
 * skipped, so a half-done sheet can come back now and the rest later. Nothing is saved while
 * any row has a problem.
 */

export type ParentSheetField =
  | 'admissionNo'
  | 'studentName'
  | 'className'
  | 'guardianName'
  | 'guardianRelationship'
  | 'guardianPhone';

/** The list's columns, in order, and other headings each is known by. */
export const PARENT_SHEET_COLUMNS: readonly {
  readonly field: ParentSheetField;
  readonly heading: string;
  /** The sheet cannot be read without it. */
  readonly required: boolean;
  readonly also: readonly string[];
}[] = [
  {
    field: 'admissionNo',
    heading: 'Admission number',
    required: true,
    also: ['Admission no', 'Reg no', 'Registration number'],
  },
  { field: 'studentName', heading: 'Student', required: false, also: ['Name', 'Student name'] },
  { field: 'className', heading: 'Class', required: false, also: [] },
  {
    field: 'guardianName',
    heading: 'Parent or guardian',
    required: true,
    also: ['Parent', 'Guardian', 'Parent name', 'Guardian name'],
  },
  { field: 'guardianRelationship', heading: 'Relationship', required: false, also: [] },
  {
    field: 'guardianPhone',
    heading: 'Parent phone',
    required: true,
    also: ['Phone', 'Guardian phone', 'Phone number'],
  },
];

export const PARENT_SHEET_MAX_ROWS = STUDENT_SHEET_MAX_ROWS;

/** A student at the school, as the PC has them. */
export interface ParentSheetStudent {
  readonly id: string;
  readonly admissionNo: string;
  readonly name: string;
  readonly className: string;
  /** They have a parent or guardian on record already. */
  readonly hasParent: boolean;
}

export interface SheetParent {
  /** The row number as the spreadsheet shows it. */
  readonly row: number;
  readonly studentId: string;
  readonly admissionNo: string;
  readonly name: string;
  readonly className: string;
  readonly guardianName: string;
  readonly guardianRelationship: string | null;
  readonly guardianPhone: string;
}

/** A filled-in row not saved, because the student got parent details since the list was made. */
export interface SkippedParent {
  readonly row: number;
  readonly admissionNo: string;
  readonly name: string;
}

export interface ParentSheetResult {
  readonly parents: SheetParent[];
  readonly skipped: SkippedParent[];
  readonly problems: SheetProblem[];
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const numberKey = (text: string) => text.toUpperCase().replace(/\s+/g, '');
/** Excel keeps a phone typed as a number without its leading 0: 8031112222 is 0803 111 2222. */
const excelPhone = (typed: string) => (/^[1-9]\d{9}$/.test(typed) ? `0${typed}` : typed);

/** Which column holds each field, from the header row; null when the row is not a header. */
function columnsOf(cells: readonly string[]): Partial<Record<ParentSheetField, number>> | null {
  const names = cells.map((cell) => squash(cell.replace(/\([^)]*\)/g, '')));
  const found: Partial<Record<ParentSheetField, number>> = {};
  for (const column of PARENT_SHEET_COLUMNS) {
    const index = names.findIndex((name) =>
      [column.heading, ...column.also].some((heading) => squash(heading) === name),
    );
    if (index >= 0) found[column.field] = index;
  }
  const complete = PARENT_SHEET_COLUMNS.every(
    (column) => !column.required || found[column.field] !== undefined,
  );
  return complete ? found : null;
}

const wholeSheet = (message: string): ParentSheetResult => ({
  parents: [],
  skipped: [],
  problems: [{ row: null, message }],
});

/** The parents in a filled-in list, or every problem that stops them being saved. */
export function parentsFromSheet(
  sheet: readonly (readonly string[])[],
  students: readonly ParentSheetStudent[],
): ParentSheetResult {
  const headerAt = sheet.slice(0, 20).findIndex((cells) => columnsOf(cells) !== null);
  if (headerAt < 0) {
    return wholeSheet(
      'No row has the column names Admission number, Parent or guardian and Parent phone. Use the list the app gives, or name the columns as it does.',
    );
  }
  const columns = columnsOf(sheet[headerAt] as readonly string[]) as Partial<
    Record<ParentSheetField, number>
  >;
  const cellOf = (cells: readonly string[], field: ParentSheetField) => {
    const index = columns[field];
    return index === undefined ? '' : (cells[index] ?? '').trim();
  };

  // Only rows with a parent's name or phone count: the rest are students not filled in yet.
  const filled = sheet
    .map((cells, index) => ({ cells, row: index + 1 }))
    .slice(headerAt + 1)
    .filter(
      ({ cells }) => cellOf(cells, 'guardianName') !== '' || cellOf(cells, 'guardianPhone') !== '',
    );
  if (filled.length > PARENT_SHEET_MAX_ROWS) {
    return wholeSheet(
      `The sheet has ${filled.length.toLocaleString('en-NG')} parents filled in. Save at most ${PARENT_SHEET_MAX_ROWS.toLocaleString('en-NG')} at a time: split it into smaller sheets.`,
    );
  }

  const byNumber = new Map(students.map((student) => [numberKey(student.admissionNo), student]));
  const problems: SheetProblem[] = [];
  const parents: SheetParent[] = [];
  const skipped: SkippedParent[] = [];
  const seenAt = new Map<string, number>();
  for (const { cells, row } of filled) {
    const at = (message: string) => problems.push({ row, message });
    const typedNumber = cellOf(cells, 'admissionNo');
    const student = byNumber.get(numberKey(typedNumber));
    if (student === undefined) {
      at(
        typedNumber === ''
          ? 'The admission number is empty. Use the list the app gives, which has it filled in.'
          : `Admission number ${typedNumber} is not a student at the school. Check the number.`,
      );
      continue;
    }
    const earlier = seenAt.get(student.id);
    if (earlier !== undefined) {
      at(`${student.name} (${student.admissionNo}) is also on row ${earlier}. Keep one row.`);
      continue;
    }
    seenAt.set(student.id, row);

    // The same checks, and the same words, as the parent fields of Edit details.
    const fields = studentDetails.pick({
      guardianName: true,
      guardianRelationship: true,
      guardianPhone: true,
    });
    const parsed = fields.safeParse({
      guardianName: nameCase(cellOf(cells, 'guardianName')),
      guardianRelationship: nameCase(cellOf(cells, 'guardianRelationship')),
      guardianPhone: excelPhone(cellOf(cells, 'guardianPhone').replace(/\s+/g, '')),
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) at(`${student.name}: ${issue.message}`);
      continue;
    }
    if (student.hasParent) {
      skipped.push({ row, admissionNo: student.admissionNo, name: student.name });
      continue;
    }
    parents.push({
      row,
      studentId: student.id,
      admissionNo: student.admissionNo,
      name: student.name,
      className: student.className,
      guardianName: parsed.data.guardianName,
      guardianRelationship: parsed.data.guardianRelationship,
      guardianPhone: parsed.data.guardianPhone,
    });
  }

  if (problems.length > 0) return { parents: [], skipped: [], problems };
  if (parents.length === 0 && skipped.length === 0) {
    return wholeSheet(
      'No parent details are filled in yet. Type each parent’s name and phone on their child’s row, save the sheet, then choose it again.',
    );
  }
  return { parents, skipped, problems: [] };
}

/** The list to fill in: a header, then one row per student with the parent columns empty. */
export function parentSheetRows(students: readonly ParentSheetStudent[]): string[][] {
  return [
    PARENT_SHEET_COLUMNS.map((column) => column.heading),
    ...students.map((student) => [
      student.admissionNo,
      student.name,
      student.className,
      '',
      '',
      '',
    ]),
  ];
}
