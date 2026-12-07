import { describe, expect, it } from 'vitest';
import {
  addStudentPayload,
  admissionNumbersFrom,
  editStudentPayload,
  formatPhone,
  nextAdmissionNo,
  studentDetails,
} from './students.js';

const ids = {
  student: '019a0000-0000-7000-8000-000000000001',
  guardian: '019a0000-0000-7000-8000-000000000002',
  link: '019a0000-0000-7000-8000-000000000003',
  history: '019a0000-0000-7000-8000-000000000004',
  klass: '019a0000-0000-7000-8000-000000000005',
  term: '019a0000-0000-7000-8000-000000000006',
};

const details = {
  admissionNo: ' dhc/2026/015 ',
  firstName: ' Chidera ',
  middleName: '',
  lastName: 'Okafor',
  gender: 'female',
  dateOfBirth: '',
  classId: ids.klass,
  admittedOn: '2026-09-14',
  guardianName: 'Ngozi Okafor',
  guardianRelationship: 'Mother',
  guardianPhone: '+234 803 000 0000',
};

describe('formatPhone', () => {
  it('writes every Nigerian mobile number the same way, as the school writes it', () => {
    for (const typed of ['08030000000', '0803 000 0000', '+2348030000000', '234 803-000-0000']) {
      expect(formatPhone(typed)).toBe('0803 000 0000');
    }
  });

  it('refuses a number that is not 11 digits from 0', () => {
    for (const typed of ['', '0803000000', '080300000001', '18030000000', 'call me']) {
      expect(formatPhone(typed)).toBeNull();
    }
  });
});

describe('studentDetails', () => {
  it('tidies the form: trimmed names, capital admission number, empty optional fields left out', () => {
    const parsed = studentDetails.parse(details);
    expect(parsed).toMatchObject({
      admissionNo: 'DHC/2026/015',
      firstName: 'Chidera',
      middleName: null,
      dateOfBirth: null,
      guardianPhone: '0803 000 0000',
    });
  });

  it('says how to fix each problem', () => {
    const result = studentDetails.safeParse({
      ...details,
      admissionNo: '',
      firstName: '',
      classId: '',
      guardianName: ' ',
      guardianPhone: '0803',
      dateOfBirth: '14/09/2015',
    });
    expect(result.success).toBe(false);
    const messages = Object.fromEntries(
      (result.error?.issues ?? []).map((issue) => [issue.path.join('.'), issue.message]),
    );
    expect(messages).toEqual({
      admissionNo: 'Enter the admission number, like DHC/2026/0015.',
      firstName: 'Enter the first name.',
      classId: 'Choose the class.',
      guardianName: "Enter the parent's or guardian's name.",
      guardianPhone: 'Enter an 11-digit phone number, like 0803 000 0000.',
      dateOfBirth: 'Enter the date of birth with the date picker, or leave it empty.',
    });
  });
});

describe('nextAdmissionNo', () => {
  // John, 7 Dec 2026: the school's prefix, the year the student joined, and a count that never
  // starts again. Each school keeps its own count.
  it('keeps counting into a new year: after DHC/2026/3833 comes DHC/2027/3834', () => {
    expect(nextAdmissionNo(['DHC/2026/3833', 'DHC/2025/3790'], 'DHC', 2027)).toBe('DHC/2027/3834');
    expect(nextAdmissionNo(['DHC/2026/3832', 'DHC/2026/3833'], 'DHC', 2026)).toBe('DHC/2026/3834');
  });

  it('counts each school on its own', () => {
    const numbers = ['DHS/2026/1519', 'DHC/2026/3833', 'DHS/2025/1488'];
    expect(nextAdmissionNo(numbers, 'DHS', 2027)).toBe('DHS/2027/1520');
    expect(nextAdmissionNo(numbers, 'DHC', 2027)).toBe('DHC/2027/3834');
  });

  it('writes at least four digits, and starts a school with no numbers yet at 0001', () => {
    expect(nextAdmissionNo(['DHC/2026/015'], 'DHC', 2026)).toBe('DHC/2026/0016');
    expect(nextAdmissionNo(['DHC/2026/3833'], 'DHS', 2026)).toBe('DHS/2026/0001');
    expect(nextAdmissionNo([], 'DHC', 2026)).toBe('DHC/2026/0001');
    expect(nextAdmissionNo(['DHC/2026/12345'], 'DHC', 2026)).toBe('DHC/2026/12346');
  });

  it('ignores numbers in any other pattern', () => {
    expect(nextAdmissionNo(['114', 'A-7', 'DHC/26/9000', 'XDHC/2026/9000'], 'DHC', 2026)).toBe(
      'DHC/2026/0001',
    );
  });
});

describe('admissionNumbersFrom', () => {
  it('gives a run of numbers for pupils moving up to the College, in the year they join it', () => {
    expect(admissionNumbersFrom(['DHC/2026/3833', 'DHS/2019/1402'], 'DHC', 2027, 3)).toEqual([
      'DHC/2027/3834',
      'DHC/2027/3835',
      'DHC/2027/3836',
    ]);
    expect(admissionNumbersFrom(['DHC/2026/3833'], 'DHC', 2027, 0)).toEqual([]);
  });
});

describe('the offline saves for students', () => {
  it('a new student carries every id, chosen on the PC', () => {
    const payload = addStudentPayload.parse({
      studentId: ids.student,
      guardianId: ids.guardian,
      studentGuardianId: ids.link,
      classHistoryId: ids.history,
      termId: ids.term,
      details,
    });
    expect(payload.details.admissionNo).toBe('DHC/2026/015');
  });

  it('an edit carries only the fields that changed, and at least one', () => {
    const payload = editStudentPayload.parse({
      studentId: ids.student,
      changes: { guardianPhone: '0803 111 2222' },
      guardianId: ids.guardian,
    });
    expect(payload.changes).toEqual({ guardianPhone: '0803 111 2222' });
    expect(
      editStudentPayload.safeParse({ studentId: ids.student, changes: {}, guardianId: null })
        .success,
    ).toBe(false);
  });
});
