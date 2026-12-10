import { describe, expect, it } from 'vitest';
import { COLLEGE, PRIMARY_SCHOOL } from './schools.js';
import { studentSheetHeader, studentsFromSheet, type SheetContext } from './student-sheet.js';

// docs/04 A1 "Add from a sheet" (John, 9 Dec 2026). Made-up names.

const Y7 = '019b1000-0000-7000-8000-000000000007';
const G1 = '019b1000-0000-7000-8000-000000000001';
const ARTS = '019b1000-0000-7000-8000-000000000011';

const context: SheetContext = {
  classes: [
    { id: Y7, name: 'Year 7', schoolId: COLLEGE.id },
    { id: G1, name: 'Grade 1', schoolId: PRIMARY_SCHOOL.id },
    { id: ARTS, name: 'Year 11 Arts', schoolId: COLLEGE.id },
  ],
  numbersInUse: ['DHC/2026/3833', 'DHS/2025/0410', 'DHC/2024/0001'],
  students: [{ name: 'Tunde Bello', classId: Y7, admissionNo: 'DHC/2026/3800' }],
  today: '2027-01-06',
};

const HEADER = studentSheetHeader();
const row = (values: Partial<Record<string, string>>) =>
  HEADER.map((heading) => values[heading] ?? '');
const ada = {
  Surname: 'OKAFOR',
  'First name': 'ADA',
  Gender: 'F',
  Class: 'year 7',
  'Parent or guardian': 'mrs ngozi okafor',
  'Parent phone': '0803 111 2222',
};

describe('studentsFromSheet', () => {
  it('reads each row as the Add student form would, giving numbers in sheet order', () => {
    const { students, problems } = studentsFromSheet(
      [
        ['NEW STUDENTS, SECOND TERM'],
        [],
        HEADER,
        row(ada),
        [],
        row({
          ...ada,
          Surname: 'Musa',
          'First name': 'Ibrahim',
          'Middle name': 'sani',
          Gender: 'male',
          Class: 'Grade 1',
          'Date of birth': '14/09/2019',
          'Date joined': '2027-01-05',
          Relationship: 'Father',
        }),
        row({ ...ada, 'First name': 'Chioma', 'Admission number': 'dhc/2027/5000' }),
        row({ ...ada, 'First name': 'Ebere', Class: 'Year 11 ARTS' }),
      ],
      context,
    );
    expect(problems).toEqual([]);
    expect(students.map((item) => [item.row, item.details.admissionNo, item.numberGiven])).toEqual([
      [4, 'DHC/2027/5001', true],
      [6, 'DHS/2027/0411', true],
      [7, 'DHC/2027/5000', false],
      // The count carries on after the highest number in the app or the sheet, never back.
      [8, 'DHC/2027/5002', true],
    ]);
    expect(students[0]).toMatchObject({
      className: 'Year 7',
      details: {
        firstName: 'Ada',
        lastName: 'Okafor',
        middleName: null,
        gender: 'female',
        classId: Y7,
        admittedOn: '2027-01-06',
        guardianName: 'Mrs Ngozi Okafor',
        guardianPhone: '0803 111 2222',
      },
    });
    expect(students[1]?.details).toMatchObject({
      middleName: 'Sani',
      dateOfBirth: '2019-09-14',
      admittedOn: '2027-01-05',
      guardianRelationship: 'Father',
    });
  });

  it('knows the columns by other common names', () => {
    const { students } = studentsFromSheet(
      [
        ['Last name', 'First Name', 'Class', 'Guardian', 'Phone Number', 'Reg No'],
        // Excel shows a phone typed as a number without its leading 0.
        ['Eze', 'Obi', 'Year 7', 'Mr Eze', '8031112222', 'DHC/2027/4000'],
      ],
      context,
    );
    expect(students[0]?.details).toMatchObject({
      lastName: 'Eze',
      admissionNo: 'DHC/2027/4000',
      guardianPhone: '0803 111 2222',
    });
  });

  it('lists every problem by row, and adds nobody until there are none', () => {
    const { students, problems } = studentsFromSheet(
      [
        HEADER,
        row({ ...ada, Class: 'Year 13', Gender: 'girl' }),
        row({ ...ada, 'First name': '', 'Parent phone': '123' }),
        row({ ...ada, 'First name': 'Bisi', 'Date of birth': '31/02/2015', Class: '' }),
        row({ ...ada, 'First name': 'Kemi', 'Date of birth': '01/01/2030' }),
        row({ ...ada, 'First name': 'Yemi', 'Admission number': 'DHC/2026/3833' }),
        row({ ...ada, 'First name': 'Sola', 'Admission number': 'DHC/2027/7000' }),
        row({ ...ada, 'First name': 'Tola', 'Admission number': 'DHC/2027/7000' }),
        row({ ...ada, 'First name': 'Tunde', Surname: 'Bello' }),
        row({ ...ada, 'First name': 'Uche' }),
        row({ ...ada, 'First name': 'Uche' }),
      ],
      context,
    );
    expect(students).toEqual([]);
    expect(problems).toEqual([
      { row: 2, message: 'Gender "girl". Use Male or Female, or leave it empty.' },
      {
        row: 2,
        message:
          'Class "Year 13" is not a class in use in the app. Write it as the app names it, like JSS 1A or Year 11 Arts.',
      },
      { row: 3, message: 'Enter the first name.' },
      { row: 3, message: 'Enter an 11-digit phone number, like 0803 000 0000.' },
      { row: 4, message: 'Date of birth "31/02/2015" is not a date. Write it like 14/09/2015.' },
      { row: 4, message: 'The class is empty. Write the class as the app names it, like Year 7.' },
      { row: 5, message: 'Date of birth 2030-01-01 is after today. Check the date.' },
      { row: 6, message: 'Admission number DHC/2026/3833 is already used in the app.' },
      { row: 8, message: 'Admission number DHC/2027/7000 is also on row 7.' },
      {
        row: 9,
        message:
          'Tunde Bello is already in Year 7 (DHC/2026/3800). Remove this row; a different child with the same name is added with Add student.',
      },
      {
        row: 11,
        message: 'Uche Okafor is also on row 10, in the same class. Remove the extra row.',
      },
    ]);
  });

  it('says what is wrong with the sheet as a whole', () => {
    const say = (sheet: string[][]) => studentsFromSheet(sheet, context).problems;
    expect(say([['Name', 'Class']])).toEqual([
      {
        row: null,
        message:
          'No row has the column names Surname and First name. Use the template, or name the columns as it does.',
      },
    ]);
    expect(say([['Surname', 'First name', 'Class', 'Parent']])).toEqual([
      { row: null, message: 'There is no Parent phone column. Add it, named as in the template.' },
    ]);
    expect(say([HEADER, []])).toEqual([{ row: null, message: 'The sheet has no students in it.' }]);
    const many = Array.from({ length: 2001 }, () => row(ada));
    expect(say([HEADER, ...many])[0]?.message).toBe(
      'The sheet has 2,001 students. Add at most 2,000 at a time: split it into smaller sheets.',
    );
  });
});
