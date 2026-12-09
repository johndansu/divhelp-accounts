import { z } from 'zod';
import { SCHOOLS } from './schools.js';

// Setup, Classes (docs/04 A11, John, 9 Dec 2026): rename and add classes, set the class each
// moves up to, and move students between classes. Admin only, online.

const id = z.uuid({ message: 'Not a valid id.' });
const schoolIds = SCHOOLS.map((school) => school.id) as [string, ...string[]];

/** Add or change a class. An empty arm is no arm. */
export const classRequest = z.object({
  name: z
    .string({ message: 'Enter the class name, like Year 10.' })
    .trim()
    .min(1, 'Enter the class name, like Year 10.')
    .max(40, 'Keep the class name under 40 characters.'),
  arm: z
    .preprocess(
      (value) => value ?? '',
      z.string().trim().max(40, 'Keep the arm under 40 characters.'),
    )
    .transform((value) => (value === '' ? null : value)),
  schoolId: z.enum(schoolIds, { message: 'Choose the school.' }),
  // Empty for the final year: its students graduate at promotion (rules §9).
  nextClassId: id.nullable(),
  isActive: z.boolean().default(true),
});

/** Move some students of one class to another, for example Year 10 into its arms. */
export const classMoveRequest = z.object({
  studentIds: z
    .array(id)
    .min(1, 'Tick the students to move.')
    .max(2000, 'Move at most 2,000 students at a time.'),
  toClassId: id,
});

export type ClassRequest = z.infer<typeof classRequest>;
export type ClassMoveRequest = z.infer<typeof classMoveRequest>;
