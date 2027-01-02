import { describe, expect, it } from 'vitest';
import {
  PARENT_SHEET_COLUMNS,
  PARENT_SHEET_MAX_ROWS,
  parentSheetRows,
  parentsFromSheet,
  type ParentSheetStudent,
} from './parent-sheet.js';

// docs/04 A1 "Parent details" (John, 2 Jan 2027). Made-up names.

const students: ParentSheetStudent[] = [
  {
    id: '019b2000-0000-7000-8000-000000000001',
    admissionNo: 'DHC/2025/0101',
    name: 'Ada Okafor',
    className: 'JSS 2',
    hasParent: false,
  },
  {
    id: '019b2000-0000-7000-8000-000000000002',
    admissionNo: 'DHC/2025/0102',
    name: 'Tunde Bello',
    className: 'JSS 2',
    hasParent: false,
  },
  {
    id: '019b2000-0000-7000-8000-000000000003',
    admissionNo: 'DHS/2024/0410',
    name: 'Sade Nwosu',
    className: 'Grade 3',
    hasParent: true,
  },
];

/** The list as the app gives it, with some parents typed in: [admission number, name, relationship, phone]. */
function filledIn(typed: readonly (readonly [string, string, string, string])[]): string[][] {
  const [header, ...rows] = parentSheetRows(students);
  const byNumber = new Map(typed.map((entry) => [entry[0], entry]));
  return [
    header as string[],
    ...rows.map((row) => {
      const entry = byNumber.get(row[0] as string);
      return entry === undefined ? row : [row[0], row[1], row[2], entry[1], entry[2], entry[3]];
    }),
  ] as string[][];
}

describe('parentSheetRows', () => {
  it('lists each student with the parent columns empty, under the column names', () => {
    const rows = parentSheetRows(students.slice(0, 1));
    expect(rows).toEqual([
      PARENT_SHEET_COLUMNS.map((column) => column.heading),
      ['DHC/2025/0101', 'Ada Okafor', 'JSS 2', '', '', ''],
    ]);
  });
});

describe('parentsFromSheet', () => {
  it('reads the filled-in rows, as Edit details would, and skips the rows left empty', () => {
    const result = parentsFromSheet(
      filledIn([['DHC/2025/0101', 'mrs ngozi okafor', 'mother', '8031112222']]),
      students,
    );
    expect(result.problems).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.parents).toEqual([
      {
        row: 2,
        studentId: students[0]!.id,
        admissionNo: 'DHC/2025/0101',
        name: 'Ada Okafor',
        className: 'JSS 2',
        guardianName: 'Mrs Ngozi Okafor',
        guardianRelationship: 'Mother',
        // Excel dropped the leading 0; it is put back.
        guardianPhone: '0803 111 2222',
      },
    ]);
  });

  it('finds the header under a title, matches numbers in any case, and the relationship may be empty', () => {
    const result = parentsFromSheet(
      [
        ['PARENTS, JSS 2'],
        [],
        ['Reg no', 'Name', 'Parent name', 'Phone number'],
        ['dhc/2025/0102', 'Tunde Bello', 'Mr Femi Bello', '+234 803 222 3333'],
      ],
      students,
    );
    expect(result.problems).toEqual([]);
    expect(result.parents).toMatchObject([
      {
        row: 4,
        admissionNo: 'DHC/2025/0102',
        guardianName: 'Mr Femi Bello',
        guardianRelationship: null,
        guardianPhone: '0803 222 3333',
      },
    ]);
  });

  it('skips a student who has parent details by now, so the newer change is kept', () => {
    const result = parentsFromSheet(
      [
        ['Admission number', 'Parent or guardian', 'Parent phone'],
        ['DHS/2024/0410', 'Mrs Bisi Nwosu', '0805 000 1111'],
        ['DHC/2025/0101', 'Mrs Ngozi Okafor', '0803 111 2222'],
      ],
      students,
    );
    expect(result.problems).toEqual([]);
    expect(result.skipped).toEqual([{ row: 2, admissionNo: 'DHS/2024/0410', name: 'Sade Nwosu' }]);
    expect(result.parents.map((parent) => parent.name)).toEqual(['Ada Okafor']);
  });

  it('refuses the whole sheet, row by row, while any row is wrong', () => {
    const result = parentsFromSheet(
      [
        ['Admission number', 'Parent or guardian', 'Relationship', 'Parent phone'],
        ['DHC/2025/0101', 'Mrs Ngozi Okafor', 'Mother', '0803 111 2222'],
        ['DHC/2099/9999', 'Mr Nobody', '', '0803 000 0000'],
        ['', 'Mrs No Number', '', '0803 000 0001'],
        ['DHC/2025/0101', 'Mrs Ngozi Okafor', '', '0803 111 2222'],
        ['DHC/2025/0102', '', '', '0803 222 3333'],
        ['DHC/2025/0102', 'Mr Femi Bello', '', '0803 22'],
      ],
      students,
    );
    expect(result.parents).toEqual([]);
    expect(result.problems).toEqual([
      {
        row: 3,
        message: 'Admission number DHC/2099/9999 is not a student at the school. Check the number.',
      },
      {
        row: 4,
        message:
          'The admission number is empty. Use the list the app gives, which has it filled in.',
      },
      { row: 5, message: 'Ada Okafor (DHC/2025/0101) is also on row 2. Keep one row.' },
      { row: 6, message: "Tunde Bello: Enter the parent's or guardian's name." },
      { row: 7, message: 'Tunde Bello (DHC/2025/0102) is also on row 6. Keep one row.' },
    ]);
  });

  it('says what is wrong with a phone number, next to the student', () => {
    const result = parentsFromSheet(
      filledIn([['DHC/2025/0102', 'Mr Femi Bello', '', '0803 22']]),
      students,
    );
    expect(result.problems).toEqual([
      { row: 3, message: 'Tunde Bello: Enter an 11-digit phone number, like 0803 000 0000.' },
    ]);
  });

  it('says so when no parent is filled in yet', () => {
    expect(parentsFromSheet(parentSheetRows(students), students).problems).toEqual([
      {
        row: null,
        message:
          'No parent details are filled in yet. Type each parent’s name and phone on their child’s row, save the sheet, then choose it again.',
      },
    ]);
  });

  it('needs the admission number, parent and phone columns', () => {
    expect(
      parentsFromSheet(
        [
          ['Student', 'Class'],
          ['Ada Okafor', 'JSS 2'],
        ],
        students,
      ).problems,
    ).toEqual([
      {
        row: null,
        message:
          'No row has the column names Admission number, Parent or guardian and Parent phone. Use the list the app gives, or name the columns as it does.',
      },
    ]);
  });

  it('takes at most 2,000 parents a sheet', () => {
    const header = ['Admission number', 'Parent or guardian', 'Parent phone'];
    const rows = Array.from({ length: PARENT_SHEET_MAX_ROWS + 1 }, () => [
      'DHC/2025/0101',
      'Mrs Ngozi Okafor',
      '0803 111 2222',
    ]);
    expect(parentsFromSheet([header, ...rows], students).problems).toEqual([
      {
        row: null,
        message:
          'The sheet has 2,001 parents filled in. Save at most 2,000 at a time: split it into smaller sheets.',
      },
    ]);
  });
});
