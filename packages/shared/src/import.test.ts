import { describe, expect, it } from 'vitest';
import {
  checkImport,
  classCounts,
  guessMapping,
  nairaCellToKobo,
  nameCase,
  schoolClassFor,
  SCHOOL_CLASSES,
  splitFirstName,
  spotCheck,
  tableFromSheet,
  type ImportContext,
  type ImportFile,
} from './import.js';
import { COLLEGE, PRIMARY_SCHOOL, schoolForClassName } from './schools.js';

// Made-up names, laid out as the old system's files are (docs/07 §1).
const LIST_HEADER = [
  'Sn',
  'Surname',
  'First Name',
  'Gender',
  'Class',
  'Status',
  'School Bill Type',
  'School',
];
const DISCOUNT_HEADER = [
  'Sn',
  'Surname',
  'First Name',
  'Class',
  'Status',
  'School Bill Type',
  'School',
  'Discount (=N=)',
];

function sheet(title: string, header: string[], rows: string[][], total?: string[]): string[][] {
  return [
    ['DIV-HELP COLLEGE'],
    ['9, OROBIYI STREET, OFF AROWOJOBE STREET, MAFOLUKU, OSHODI, LAGOS, NIGERIA.'],
    [],
    [title],
    [],
    header,
    ...rows,
    ...(total ? [[], total] : []),
  ];
}

function file(id: string, kind: ImportFile['kind'], rows: string[][]): ImportFile {
  const table = tableFromSheet(rows);
  if (!table) throw new Error('no table');
  return { id, kind, fileName: `${id}.xlsx`, table };
}

const year9List = file(
  'year9-list',
  'students',
  sheet('LIST OF ACTIVE YEAR 9 STUDENTS', LIST_HEADER, [
    ['1', 'ADEBAYO', 'TOLU GRACE', 'FEMALE', 'YEAR 9', 'ACTIVE', 'REGULAR', 'COLLEGE'],
    ['2', 'OKAFOR-NWOSU', 'EMEKA', 'MALE', 'YEAR 9', 'ACTIVE', 'NEW IN-TAKE', 'COLLEGE'],
    ['3', 'BELLO', 'SADE', 'FEMALE', 'YEAR 9', 'INACTIVE', 'REGULAR', 'COLLEGE'],
  ]),
);
const pupilsList = file(
  'pupils-list',
  'students',
  sheet('LIST OF ACTIVE PUPILS', LIST_HEADER, [
    ['1', 'ADEBAYO', 'TOLU', 'MALE', 'GRADE 2', 'ACTIVE', 'REGULAR', 'PRIMARY'],
    ['2', 'ADEBAYO', 'TOLU', 'FEMALE', 'TODDLER 1', 'ACTIVE', 'REGULAR', 'PRIMARY'],
  ]),
);
const year9Discounts = file(
  'year9-discounts',
  'discounts',
  sheet(
    'REPORT OF DISCOUNT FOR ACTIVE YEAR 9 STUDENTS',
    [...DISCOUNT_HEADER, 'Discount type'],
    [
      [
        '1',
        'ADEBAYO',
        'TOLU GRACE',
        'YEAR 9',
        'ACTIVE',
        'REGULAR',
        'COLLEGE',
        '11100.00',
        'Sibling',
      ],
      [
        '2',
        'OKAFOR-NWOSU',
        'EMEKA',
        'YEAR 9',
        'ACTIVE',
        'NEW IN-TAKE',
        'COLLEGE',
        '5000',
        'One-off',
      ],
      ['3', 'BELLO', 'SADE', 'YEAR 9', 'INACTIVE', 'REGULAR', 'COLLEGE', '1000', ''],
    ],
    ['', '', '', '', '', '', 'TOTAL DISCOUNT', '17100.00'],
  ),
);

const context: ImportContext = {
  discountTypes: [
    { id: 'sibling', name: 'Sibling', valueKind: 'fixed' },
    { id: 'scholarship', name: 'Scholarship', valueKind: 'percent' },
  ],
  admissionNumbersInUse: ['DHC/2020/0001'],
};

describe('tableFromSheet', () => {
  it('skips the heading lines, reads to the blank row, and keeps the total row', () => {
    const table = year9Discounts.table;
    expect(table.header).toEqual([...DISCOUNT_HEADER, 'Discount type']);
    expect(table.rows.map((row) => row.row)).toEqual([7, 8, 9]);
    expect(table.total).toEqual({
      row: 11,
      cells: ['', '', '', '', '', '', 'TOTAL DISCOUNT', '17100.00'],
    });
  });

  it('stops at a blank row that no total follows, and finds no list without an Sn row', () => {
    const table = tableFromSheet([['Sn', 'Surname'], ['1', 'A'], [], ['notes'], ['2', 'B']]);
    expect(table?.rows).toEqual([{ row: 2, cells: ['1', 'A'] }]);
    expect(table?.total).toBeNull();
    expect(tableFromSheet([['Name'], ['A']])).toBeNull();
  });
});

describe('cleaning (docs/07 §3, §4)', () => {
  it('writes names in ordinary case, keeping hyphens, apostrophes and initials', () => {
    expect(nameCase('ADEYEMI')).toBe('Adeyemi');
    expect(nameCase(' TUNDE-ISIAKA ')).toBe('Tunde-Isiaka');
    expect(nameCase("O'NEIL")).toBe("O'Neil");
    expect(splitFirstName('TAIWO ANUOLUWA E.')).toEqual({
      firstName: 'Taiwo',
      middleName: 'Anuoluwa E.',
    });
    expect(splitFirstName('DAVID')).toEqual({ firstName: 'David', middleName: null });
  });

  it('reads naira from the digits, to the kobo, and refuses what it cannot read', () => {
    expect(nairaCellToKobo('11100.00')).toBe(1_110_000n);
    expect(nairaCellToKobo('533000')).toBe(53_300_000n);
    expect(nairaCellToKobo('₦1,500.5')).toBe(150_050n);
    expect(nairaCellToKobo('0.00')).toBe(0n);
    for (const bad of ['1,1100', '-500', '12.345', 'ten', ''])
      expect(nairaCellToKobo(bad)).toBeNull();
  });

  it('knows the school classes by their old names, in the school order', () => {
    expect(schoolClassFor('YEAR 10 COMBINE CLASS')).toMatchObject({
      name: 'Year 10',
      arm: null,
      next: null,
    });
    // John, 9 Dec 2026: Year 10 has the arms of Year 11 and 12, each moving up to its own.
    expect(schoolClassFor('YEAR 10 SCIENCE')).toMatchObject({
      name: 'Year 10',
      arm: 'Science',
      next: 'Year 11 Science',
    });
    expect(schoolClassFor('YEAR 9')).toMatchObject({ next: 'Year 10' });
    expect(schoolClassFor('year 11 arts')).toMatchObject({
      name: 'Year 11',
      arm: 'Arts',
      schoolId: COLLEGE.id,
    });
    expect(schoolClassFor('GRADE 5')).toMatchObject({
      schoolId: PRIMARY_SCHOOL.id,
      next: 'Year 7',
    });
    expect(schoolClassFor('GRADE 6')).toBeNull();
    // Every class in the list names the school schoolForClassName gives it.
    for (const schoolClass of SCHOOL_CLASSES) {
      expect(schoolForClassName(schoolClass.name).id, schoolClass.name).toBe(schoolClass.schoolId);
    }
    expect(schoolForClassName('Year 70').id).toBe(PRIMARY_SCHOOL.id);
    expect(SCHOOL_CLASSES.map((c) => c.levelOrder)).toEqual(
      [...SCHOOL_CLASSES.map((c) => c.levelOrder)].sort((a, b) => a - b),
    );
    expect(SCHOOL_CLASSES.filter((c) => c.next === null).map((c) => c.oldName)).toEqual([
      'YEAR 10 COMBINE CLASS',
      'YEAR 12 ARTS',
      'YEAR 12 COMMERCIAL',
      'YEAR 12 SCIENCE',
    ]);
  });

  it('matches columns by the old headings, or by a saved mapping', () => {
    expect(guessMapping('students', LIST_HEADER)).toMatchObject({
      surname: 'Surname',
      admissionNo: null,
    });
    const header = ['No', 'Last', 'Given', 'Sex', 'Form', 'State'];
    expect(guessMapping('students', header, { surname: 'last', firstName: 'Given' })).toMatchObject(
      {
        surname: 'Last',
        firstName: 'Given',
        gender: 'Sex',
        className: null,
      },
    );
  });
});

describe('checkImport', () => {
  const clean = checkImport([year9Discounts, pupilsList, year9List], {}, context);

  it('cleans every row and leaves out INACTIVE students (John, 9 Dec 2026)', () => {
    expect(clean.problems).toEqual([]);
    expect(
      clean.students.map((s) => [
        s.lastName,
        s.firstName,
        s.middleName,
        s.gender,
        s.schoolClass.name,
        s.newIntake,
      ]),
    ).toEqual([
      ['Adebayo', 'Tolu', null, 'male', 'Grade 2', false],
      ['Adebayo', 'Tolu', null, 'female', 'Toddler 1', false],
      ['Adebayo', 'Tolu', 'Grace', 'female', 'Year 9', false],
      ['Okafor-Nwosu', 'Emeka', null, 'male', 'Year 9', true],
    ]);
    expect(clean.leftOut).toEqual([
      {
        fileName: 'year9-list.xlsx',
        row: 9,
        name: 'Bello Sade',
        className: 'YEAR 9',
        reason: 'Marked INACTIVE in the old system',
      },
    ]);
  });

  it('carries on only typed discounts; one-off ones are counted but not carried (docs/07 §4)', () => {
    expect(clean.discounts.map((d) => [d.studentKey, d.amountKobo, d.discountTypeId])).toEqual([
      ['ADEBAYO|TOLU GRACE|YEAR 9', 1_110_000n, 'sibling'],
      ['OKAFOR-NWOSU|EMEKA|YEAR 9', 500_000n, null],
    ]);
    expect(classCounts(clean)).toEqual([
      {
        className: 'Toddler 1',
        schoolId: PRIMARY_SCHOOL.id,
        students: 1,
        withDiscount: 0,
        discountKobo: 0n,
        carriedKobo: 0n,
      },
      {
        className: 'Grade 2',
        schoolId: PRIMARY_SCHOOL.id,
        students: 1,
        withDiscount: 0,
        discountKobo: 0n,
        carriedKobo: 0n,
      },
      {
        className: 'Year 9',
        schoolId: COLLEGE.id,
        students: 2,
        withDiscount: 2,
        discountKobo: 1_610_000n,
        carriedKobo: 1_110_000n,
      },
    ]);
  });

  it('asks the Admin to confirm the same name in two classes', () => {
    expect(clean.notices).toEqual([
      {
        message: 'Adebayo Tolu is in Grade 2 and Toddler 1. Confirm these are different children.',
        rows: [
          { fileName: 'pupils-list.xlsx', row: 7 },
          { fileName: 'pupils-list.xlsx', row: 8 },
        ],
      },
    ]);
  });

  it('gives the same result whatever order the files come in (docs/07 §8)', () => {
    expect(checkImport([year9List, pupilsList, year9Discounts], {}, context)).toEqual(clean);
  });

  it('lists every problem in a file with deliberate errors, with its row', () => {
    const broken = file(
      'broken-list',
      'students',
      sheet(
        'LIST',
        [...LIST_HEADER, 'Admission number'],
        [
          ['1', 'OKON', 'EMEKA', 'M', 'YEAR 13', 'ACTIVE', 'REGULAR', 'COLLEGE', ''],
          ['2', 'IBE', 'ADA', 'FEMALE', 'YEAR 9', 'ACTIVE', 'REGULAR', 'PRIMARY', 'DHS/2021/0065'],
          ['3', 'IBE', 'ADA', 'FEMALE', 'YEAR 9', 'LEFT', 'REGULAR', 'COLLEGE', 'DHC/2020/0001'],
          ['4', '', 'OBI', 'MALE', 'YEAR 8', 'ACTIVE', 'REGULAR', 'COLLEGE', 'DHC-2021-7'],
          ['5', 'UDO', 'KEMI', 'FEMALE', 'YEAR 8', 'ACTIVE', 'REGULAR', 'COLLEGE', 'DHC/2021/0007'],
          ['6', 'UDO', 'BOLA', 'FEMALE', 'YEAR 8', 'ACTIVE', 'REGULAR', 'COLLEGE', 'DHC/2021/0007'],
        ],
      ),
    );
    const badDiscounts = file(
      'broken-discounts',
      'discounts',
      sheet(
        'DISCOUNTS',
        [...DISCOUNT_HEADER, 'Discount type'],
        [
          ['1', 'UDO', 'KEMI', 'YEAR 8', 'ACTIVE', 'REGULAR', 'COLLEGE', '1,1100', ''],
          ['2', 'NOBODY', 'HERE', 'YEAR 8', 'ACTIVE', 'REGULAR', 'COLLEGE', '500', ''],
          ['3', 'UDO', 'BOLA', 'YEAR 8', 'ACTIVE', 'REGULAR', 'COLLEGE', '700', 'Bursary'],
          ['4', 'UDO', 'BOLA', 'YEAR 8', 'ACTIVE', 'REGULAR', 'COLLEGE', '700', 'Scholarship'],
        ],
        ['TOTAL DISCOUNT', '2000'],
      ),
    );
    const totalWrong = file(
      'wrong-total',
      'discounts',
      sheet(
        'DISCOUNTS',
        DISCOUNT_HEADER,
        [['1', 'UDO', 'KEMI', 'YEAR 8', 'ACTIVE', 'REGULAR', 'COLLEGE', '100']],
        ['TOTAL DISCOUNT', '150'],
      ),
    );
    const noColumns = file('no-columns', 'discounts', [
      ['Sn', 'Name'],
      ['1', 'A'],
    ]);
    const result = checkImport([broken, badDiscounts, totalWrong, noColumns], {}, context);
    expect(result.problems.map((p) => `${p.fileName} ${p.row ?? '-'}: ${p.message}`)).toEqual([
      'broken-discounts.xlsx 7: Discount "1,1100" cannot be read. Use an amount such as 11100.00.',
      'broken-discounts.xlsx 8: No student NOBODY HERE in YEAR 8 in the student lists. Correct the name or class, or add the student to a list.',
      'broken-discounts.xlsx 9: Discount type "Bursary" is not set up. Add it in Setup, Discount types, or correct it.',
      'broken-discounts.xlsx 10: Scholarship is a percentage in Setup, but the old report gives naira. Choose a type that is a fixed amount.',
      'broken-discounts.xlsx 10: This student already has a discount in broken-discounts.xlsx row 9. Keep one row.',
      'broken-list.xlsx 7: Class "YEAR 13" is not one of the school\'s classes. Correct the class.',
      'broken-list.xlsx 7: Gender "M". Use MALE or FEMALE.',
      'broken-list.xlsx 8: Admission number DHS/2021/0065 is for the other school: YEAR 9 numbers start DHC.',
      'broken-list.xlsx 8: YEAR 9 is a College class but the row says PRIMARY.',
      'broken-list.xlsx 9: Admission number DHC/2020/0001 is already used in the app.',
      'broken-list.xlsx 9: IBE ADA is listed twice in YEAR 9 (also row 8). Remove the extra row, or correct the name.',
      'broken-list.xlsx 9: Status "LEFT". Use ACTIVE or INACTIVE.',
      'broken-list.xlsx 10: Admission number "DHC-2021-7" does not follow the pattern DHS/2021/0065.',
      'broken-list.xlsx 10: The surname is empty.',
      'broken-list.xlsx 12: Admission number DHC/2021/0007 is also given to broken-list.xlsx row 11.',
      'no-columns.xlsx -: No column is matched to Class. Choose the column that holds it.',
      'no-columns.xlsx -: No column is matched to Discount. Choose the column that holds it.',
      'no-columns.xlsx -: No column is matched to First name. Choose the column that holds it.',
      'no-columns.xlsx -: No column is matched to Status. Choose the column that holds it.',
      'no-columns.xlsx -: No column is matched to Surname. Choose the column that holds it.',
      'wrong-total.xlsx 9: The rows add up to ₦100 but the total row says ₦150. Check the amounts.',
    ]);
  });

  it('flags a two-word surname for the Admin to check', () => {
    const odd = file(
      'odd',
      'students',
      sheet('LIST', LIST_HEADER, [
        ['1', 'HAPPY JACOB', 'JOY', 'FEMALE', 'GRADE 1', 'ACTIVE', 'REGULAR', 'PRIMARY'],
      ]),
    );
    expect(checkImport([odd], {}, context).notices.map((n) => n.message)).toEqual([
      'The surname "Happy Jacob" has two words. Check the surname and first name are in the right columns.',
    ]);
  });
});

describe('spotCheck', () => {
  it('picks the same students for the same run, and different ones for another run', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ key: `s${i}` }));
    const first = spotCheck(items, 'run-1');
    expect(first).toHaveLength(20);
    expect(new Set(first.map((i) => i.key)).size).toBe(20);
    expect(spotCheck([...items].reverse(), 'run-1')).toEqual(first);
    expect(spotCheck(items, 'run-2')).not.toEqual(first);
    expect(spotCheck(items.slice(0, 3), 'run-1')).toHaveLength(3);
  });
});
