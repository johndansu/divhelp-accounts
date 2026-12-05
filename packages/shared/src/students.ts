import { z } from 'zod';

// Students and their parent or guardian (docs/02, docs/04 A2), shared so the form, the PC's
// offline save and the API all check exactly the same thing. Messages say how to fix it.

const id = z.uuid({ message: 'Not a valid id.' });

/** "0803 000 0000": how the school writes a Nigerian mobile number. Null if it is not one. */
export function formatPhone(typed: string): string | null {
  let digits = typed.replace(/[\s\-()]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (digits.startsWith('234')) digits = `0${digits.slice(3)}`;
  if (!/^0\d{10}$/.test(digits)) return null;
  return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
}

const emptyToNull = (value: unknown) => (value === '' || value === undefined ? null : value);

/** Text the form may leave empty: stored as null, not as "". */
const optionalText = (max: number, message: string) =>
  z
    .preprocess((value) => value ?? '', z.string().trim().max(max, message))
    .transform((value) => (value === '' ? null : value));

const requiredText = (max: number, message: string) =>
  z.string({ message }).trim().min(1, message).max(max, message);

const phone = z
  .string({ message: 'Enter an 11-digit phone number, like 0803 000 0000.' })
  .transform((typed, context) => {
    const formatted = formatPhone(typed);
    if (formatted === null) {
      context.addIssue({
        code: 'custom',
        message: 'Enter an 11-digit phone number, like 0803 000 0000.',
      });
      return z.NEVER;
    }
    return formatted;
  });

/** What the Add student and Edit details forms collect (docs/04 A1 and A2). */
export const studentDetails = z.object({
  admissionNo: z
    .string({ message: 'Enter the admission number, like DHC/2026/015.' })
    .trim()
    .min(1, 'Enter the admission number, like DHC/2026/015.')
    .max(30, 'An admission number has at most 30 characters.')
    .transform((value) => value.toUpperCase()),
  firstName: requiredText(60, 'Enter the first name.'),
  middleName: optionalText(60, 'A middle name has at most 60 characters.'),
  lastName: requiredText(60, 'Enter the surname.'),
  // Left out or empty means not given. No .default(): in an edit it would add the field.
  gender: z.preprocess(emptyToNull, z.enum(['female', 'male']).nullable()),
  dateOfBirth: z.preprocess(
    emptyToNull,
    z.iso
      .date({ message: 'Enter the date of birth with the date picker, or leave it empty.' })
      .nullable(),
  ),
  classId: id.or(z.literal('')).refine((value) => value !== '', 'Choose the class.'),
  // Students imported from the old system may have no date; the Add form fills in today.
  admittedOn: z.preprocess(
    emptyToNull,
    z.iso.date({ message: 'Enter the date they joined with the date picker.' }).nullable(),
  ),
  guardianName: requiredText(120, "Enter the parent's or guardian's name."),
  guardianRelationship: optionalText(40, 'At most 40 characters.'),
  guardianPhone: phone,
});

export type StudentDetailsInput = z.input<typeof studentDetails>;
export type StudentDetails = z.infer<typeof studentDetails>;
export type StudentField = keyof StudentDetails;

/** Where each field lives: the student row, or their main parent or guardian's row. */
export const STUDENT_COLUMNS: Readonly<
  Record<StudentField, { readonly table: 'students' | 'guardians'; readonly column: string }>
> = {
  admissionNo: { table: 'students', column: 'admission_no' },
  firstName: { table: 'students', column: 'first_name' },
  middleName: { table: 'students', column: 'middle_name' },
  lastName: { table: 'students', column: 'last_name' },
  gender: { table: 'students', column: 'gender' },
  dateOfBirth: { table: 'students', column: 'date_of_birth' },
  classId: { table: 'students', column: 'class_id' },
  admittedOn: { table: 'students', column: 'admitted_on' },
  guardianName: { table: 'guardians', column: 'full_name' },
  guardianRelationship: { table: 'guardians', column: 'relationship' },
  guardianPhone: { table: 'guardians', column: 'phone' },
};

const ADMISSION = /^([A-Z]+)\/(\d{4})\/(\d+)$/;

/**
 * The next admission number in the school's own pattern ("DHC/2026/015"), from the numbers
 * on this PC. A suggestion only: the accountant may change it. Empty when there is no pattern.
 */
export function nextAdmissionNo(existing: readonly string[], year: number): string {
  const codes = new Map<string, number>();
  const parsed = existing.flatMap((text) => {
    const match = ADMISSION.exec(text);
    if (match === null) return [];
    const code = match[1] as string;
    codes.set(code, (codes.get(code) ?? 0) + 1);
    return [{ code, year: Number.parseInt(match[2] as string, 10), digits: match[3] as string }];
  });
  if (parsed.length === 0) return '';
  const code = [...codes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] as string;
  const ours = parsed.filter((number) => number.code === code);
  const thisYear = ours.filter((number) => number.year === year);
  const width = Math.max(3, ...(thisYear.length > 0 ? thisYear : ours).map((n) => n.digits.length));
  const next =
    thisYear.reduce((high, number) => Math.max(high, Number.parseInt(number.digits, 10)), 0) + 1;
  return `${code}/${year}/${String(next).padStart(width, '0')}`;
}

/** Add student, saved on the PC (docs/06 §3): every id chosen there. */
export const addStudentPayload = z.object({
  studentId: id,
  guardianId: id,
  studentGuardianId: id,
  classHistoryId: id,
  // The open term when the student was added, for their class history. Null if none is open.
  termId: id.nullable(),
  details: studentDetails,
});

/** Edit details, saved on the PC: only the fields that changed (docs/06 §8). */
export const editStudentPayload = z.object({
  studentId: id,
  changes: studentDetails
    .partial()
    .refine((changes) => Object.keys(changes).length > 0, 'Nothing was changed.'),
  // The main parent or guardian the guardian fields belong to.
  guardianId: id.nullable(),
  // Set when the student had no parent or guardian yet: the edit adds one.
  newStudentGuardianId: id.nullable().default(null),
  // Set when the class changed while a term is open, for the class history.
  classHistoryId: id.nullable().default(null),
  termId: id.nullable().default(null),
});

export type AddStudentPayload = z.infer<typeof addStudentPayload>;
export type EditStudentPayload = z.infer<typeof editStudentPayload>;
