import { nameCase } from './import.js';
import { admissionPrefixOf } from './schools.js';
import { readStatementDate } from './statement-file.js';
import { nextAdmissionNo, studentDetails, type StudentDetails } from './students.js';

/**
 * Add students from a sheet (docs/04 A1, John, 9 Dec 2026): an Excel or CSV list of new
 * students, read on the office PC. Each row is checked as the Add student form checks it;
 * nothing is added until the whole sheet has no problems, then every row is added as if typed
 * into the form. Students only: discounts are given on each student's page.
 */

export type StudentSheetField =
  | 'lastName'
  | 'firstName'
  | 'middleName'
  | 'gender'
  | 'dateOfBirth'
  | 'className'
  | 'admittedOn'
  | 'admissionNo'
  | 'guardianName'
  | 'guardianRelationship'
  | 'guardianPhone';

/** The template's columns, in order, and other headings each is known by. */
export const STUDENT_SHEET_COLUMNS: readonly {
  readonly field: StudentSheetField;
  readonly heading: string;
  readonly required: boolean;
  readonly also: readonly string[];
}[] = [
  { field: 'lastName', heading: 'Surname', required: true, also: ['Last name'] },
  { field: 'firstName', heading: 'First name', required: true, also: [] },
  { field: 'middleName', heading: 'Middle name', required: false, also: ['Other names'] },
  { field: 'gender', heading: 'Gender', required: false, also: ['Sex'] },
  { field: 'dateOfBirth', heading: 'Date of birth', required: false, also: ['DOB'] },
  { field: 'className', heading: 'Class', required: true, also: [] },
  { field: 'admittedOn', heading: 'Date joined', required: false, also: ['Date of admission'] },
  {
    field: 'admissionNo',
    heading: 'Admission number',
    required: false,
    also: ['Admission no', 'Reg no', 'Registration number'],
  },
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

export const STUDENT_SHEET_MAX_ROWS = 2000;

export interface SheetClass {
  readonly id: string;
  /** As the app writes it: "Year 11 Arts". */
  readonly name: string;
  readonly schoolId: string;
}

export interface SheetContext {
  /** The classes in use. */
  readonly classes: readonly SheetClass[];
  /** Every admission number the app has given, now or before. */
  readonly numbersInUse: readonly string[];
  /** Students at the school now, to catch a sheet added twice. */
  readonly students: readonly { name: string; classId: string; admissionNo: string }[];
  /** yyyy-mm-dd, for a row with no date joined. */
  readonly today: string;
}

export interface SheetStudent {
  /** The row number as the spreadsheet shows it. */
  readonly row: number;
  readonly details: StudentDetails;
  readonly className: string;
  /** The app chose the admission number: the row had none. */
  readonly numberGiven: boolean;
}

export interface SheetProblem {
  /** Null for a problem with the whole sheet. */
  readonly row: number | null;
  readonly message: string;
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const fullName = (details: Pick<StudentDetails, 'firstName' | 'middleName' | 'lastName'>) =>
  [details.firstName, details.middleName, details.lastName].filter(Boolean).join(' ');

/** Excel keeps a phone typed as a number without its leading 0: 8031112222 is 0803 111 2222. */
const excelPhone = (typed: string) => (/^[1-9]\d{9}$/.test(typed) ? `0${typed}` : typed);

/** Which column holds each field, from the header row; null when the row is not a header. */
function columnsOf(cells: readonly string[]): Partial<Record<StudentSheetField, number>> | null {
  // "Middle name (optional)", as the template writes it, is the Middle name column.
  const names = cells.map((cell) => squash(cell.replace(/\([^)]*\)/g, '')));
  const found: Partial<Record<StudentSheetField, number>> = {};
  for (const column of STUDENT_SHEET_COLUMNS) {
    const index = names.findIndex((name) =>
      [column.heading, ...column.also].some((heading) => squash(heading) === name),
    );
    if (index >= 0) found[column.field] = index;
  }
  return found.lastName !== undefined && found.firstName !== undefined ? found : null;
}

/** The students in a sheet, or every problem that stops them being added. */
export function studentsFromSheet(
  sheet: readonly (readonly string[])[],
  context: SheetContext,
): { students: SheetStudent[]; problems: SheetProblem[] } {
  const headerAt = sheet.slice(0, 20).findIndex((cells) => columnsOf(cells) !== null);
  if (headerAt < 0) {
    return {
      students: [],
      problems: [
        {
          row: null,
          message:
            'No row has the column names Surname and First name. Use the template, or name the columns as it does.',
        },
      ],
    };
  }
  const columns = columnsOf(sheet[headerAt] as readonly string[]) as Partial<
    Record<StudentSheetField, number>
  >;
  const missing = STUDENT_SHEET_COLUMNS.filter(
    (column) => column.required && columns[column.field] === undefined,
  );
  if (missing.length > 0) {
    return {
      students: [],
      problems: missing.map((column) => ({
        row: null,
        message: `There is no ${column.heading} column. Add it, named as in the template.`,
      })),
    };
  }

  const rows = sheet
    .map((cells, index) => ({ cells, row: index + 1 }))
    .slice(headerAt + 1)
    .filter(({ cells }) => cells.some((cell) => cell.trim() !== ''));
  if (rows.length === 0) {
    return { students: [], problems: [{ row: null, message: 'The sheet has no students in it.' }] };
  }
  if (rows.length > STUDENT_SHEET_MAX_ROWS) {
    return {
      students: [],
      problems: [
        {
          row: null,
          message: `The sheet has ${rows.length.toLocaleString('en-NG')} students. Add at most ${STUDENT_SHEET_MAX_ROWS.toLocaleString('en-NG')} at a time: split it into smaller sheets.`,
        },
      ],
    };
  }

  const classByName = new Map(context.classes.map((klass) => [squash(klass.name), klass]));
  const problems: SheetProblem[] = [];
  const read: { row: number; details: StudentDetails; klass: SheetClass; given: boolean }[] = [];
  for (const { cells, row } of rows) {
    const at = (message: string) => problems.push({ row, message });
    const cell = (field: StudentSheetField) => {
      const index = columns[field];
      return index === undefined ? '' : (cells[index] ?? '').trim();
    };
    const rowProblems = problems.length;

    const gender = squash(cell('gender'));
    const genderValue =
      gender === ''
        ? null
        : ['male', 'm'].includes(gender)
          ? 'male'
          : ['female', 'f'].includes(gender)
            ? 'female'
            : undefined;
    if (genderValue === undefined)
      at(`Gender "${cell('gender')}". Use Male or Female, or leave it empty.`);

    const date = (field: StudentSheetField, words: string) => {
      const text = cell(field);
      if (text === '') return null;
      const iso = readStatementDate(text);
      if (iso === null) at(`${words} "${text}" is not a date. Write it like 14/09/2015.`);
      return iso;
    };
    const dateOfBirth = date('dateOfBirth', 'Date of birth');
    const admittedOn = date('admittedOn', 'Date joined') ?? context.today;
    if (dateOfBirth !== null && dateOfBirth > context.today) {
      at(`Date of birth ${dateOfBirth} is after today. Check the date.`);
    }

    const klass = classByName.get(squash(cell('className')));
    if (klass === undefined) {
      at(
        cell('className') === ''
          ? 'The class is empty. Write the class as the app names it, like Year 7.'
          : `Class "${cell('className')}" is not a class in use in the app. Write it as the app names it, like JSS 1A or Year 11 Arts.`,
      );
    }

    const typedNumber = cell('admissionNo').toUpperCase().replace(/\s+/g, '');
    const parsed = studentDetails.safeParse({
      admissionNo: typedNumber === '' ? 'PENDING' : typedNumber,
      firstName: nameCase(cell('firstName')),
      middleName: nameCase(cell('middleName')),
      lastName: nameCase(cell('lastName')),
      gender: genderValue ?? null,
      dateOfBirth,
      classId: klass?.id ?? '',
      admittedOn,
      guardianName: nameCase(cell('guardianName')),
      guardianRelationship: cell('guardianRelationship'),
      guardianPhone: excelPhone(cell('guardianPhone')),
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        // The class has its own message above.
        if (issue.path[0] !== 'classId') at(issue.message);
      }
    }
    if (parsed.success && klass !== undefined && problems.length === rowProblems) {
      read.push({ row, details: parsed.data, klass, given: typedNumber === '' });
    }
  }

  // Numbers typed in the sheet: each once, and none the app has given.
  const inUse = new Set(context.numbersInUse.map((number) => number.toUpperCase()));
  const typedAt = new Map<string, number>();
  for (const item of read.filter((entry) => !entry.given)) {
    const number = item.details.admissionNo;
    const earlier = typedAt.get(number);
    if (earlier !== undefined) {
      problems.push({
        row: item.row,
        message: `Admission number ${number} is also on row ${earlier}.`,
      });
    } else if (inUse.has(number)) {
      problems.push({
        row: item.row,
        message: `Admission number ${number} is already used in the app.`,
      });
    }
    typedAt.set(number, item.row);
  }

  // The same child twice: in the sheet, or already at the school in that class.
  const seen = new Map<string, number>();
  const atSchool = new Map(
    context.students.map((student) => [`${squash(student.name)}|${student.classId}`, student]),
  );
  for (const item of read) {
    const key = `${squash(fullName(item.details))}|${item.details.classId}`;
    const earlier = seen.get(key);
    const there = atSchool.get(key);
    if (earlier !== undefined) {
      problems.push({
        row: item.row,
        message: `${fullName(item.details)} is also on row ${earlier}, in the same class. Remove the extra row.`,
      });
    } else if (there !== undefined) {
      problems.push({
        row: item.row,
        message: `${fullName(item.details)} is already in ${item.klass.name} (${there.admissionNo}). Remove this row; a different child with the same name is added with Add student.`,
      });
    }
    seen.set(key, item.row);
  }

  if (problems.length > 0) {
    return { students: [], problems: [...problems].sort((a, b) => (a.row ?? 0) - (b.row ?? 0)) };
  }

  // The rest get the school's next numbers, in sheet order (John, 7 Dec 2026).
  const taken = [...context.numbersInUse, ...typedAt.keys()];
  const students = read.map((item) => {
    let details = item.details;
    if (item.given) {
      const prefix = admissionPrefixOf(item.klass.schoolId) ?? 'DH';
      const year = Number.parseInt((details.admittedOn ?? context.today).slice(0, 4), 10);
      const number = nextAdmissionNo(taken, prefix, year);
      taken.push(number);
      details = { ...details, admissionNo: number };
    }
    return { row: item.row, details, className: item.klass.name, numberGiven: item.given };
  });
  return { students, problems: [] };
}

/** The template's header row, for the Excel and CSV templates. */
export const studentSheetHeader = (): string[] =>
  STUDENT_SHEET_COLUMNS.map((column) => column.heading);
