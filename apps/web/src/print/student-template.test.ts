import { studentsFromSheet, type SheetContext } from '@divhelp/shared';
import { describe, expect, it } from 'vitest';
import { studentTemplateSheet, templateHeadings } from './student-template.js';

const context: SheetContext = {
  classes: [{ id: '0190a000-0000-7000-8000-0000000c1a55', name: 'Year 7', schoolId: 'college' }],
  numbersInUse: [],
  students: [],
  today: '2027-01-12',
};

describe('the template for Add from a sheet (docs/04 A1)', () => {
  it('has only the column names, marking the ones a row may leave empty', () => {
    expect(templateHeadings()).toEqual([
      'Surname',
      'First name',
      'Middle name (optional)',
      'Gender (optional)',
      'Date of birth (optional)',
      'Class',
      'Date joined (optional)',
      'Admission number (optional)',
      'Parent or guardian',
      'Relationship (optional)',
      'Parent phone',
    ]);
    expect(studentTemplateSheet()).toHaveLength(1);
  });

  it('reads back once filled in', () => {
    const row = ['Obi', 'Ada', '', 'F', '', 'Year 7', '', '', 'Mrs Obi', 'Mother', '08031112222'];
    const { students, problems } = studentsFromSheet([templateHeadings(), row], context);
    expect(problems).toEqual([]);
    expect(students[0]?.details).toMatchObject({
      firstName: 'Ada',
      gender: 'female',
      guardianRelationship: 'Mother',
      admittedOn: '2027-01-12',
    });
  });
});
