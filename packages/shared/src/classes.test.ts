import { describe, expect, it } from 'vitest';
import { classMoveRequest, classRequest } from './classes.js';
import { COLLEGE } from './schools.js';

const NEXT = '019b0000-0000-7000-8000-000000000001';

describe('classRequest', () => {
  it('trims the name and keeps an empty arm as no arm', () => {
    expect(
      classRequest.parse({ name: ' Year 10 ', arm: '  ', schoolId: COLLEGE.id, nextClassId: null }),
    ).toEqual({
      name: 'Year 10',
      arm: null,
      schoolId: COLLEGE.id,
      nextClassId: null,
      isActive: true,
    });
    expect(
      classRequest.parse({
        name: 'Year 10',
        arm: 'Arts',
        schoolId: COLLEGE.id,
        nextClassId: NEXT,
        isActive: false,
      }),
    ).toMatchObject({ arm: 'Arts', nextClassId: NEXT, isActive: false });
  });

  it('refuses a missing name or a school the app does not know, with words to fix it', () => {
    const empty = classRequest.safeParse({ name: '', schoolId: COLLEGE.id, nextClassId: null });
    expect(empty.success).toBe(false);
    expect(empty.error?.issues[0]?.message).toBe('Enter the class name, like Year 10.');
    const school = classRequest.safeParse({ name: 'Year 7', schoolId: NEXT, nextClassId: null });
    expect(school.error?.issues[0]?.message).toBe('Choose the school.');
  });
});

describe('classMoveRequest', () => {
  it('needs at least one student', () => {
    const none = classMoveRequest.safeParse({ studentIds: [], toClassId: NEXT });
    expect(none.error?.issues[0]?.message).toBe('Tick the students to move.');
    expect(classMoveRequest.parse({ studentIds: [NEXT], toClassId: NEXT }).studentIds).toEqual([
      NEXT,
    ]);
  });
});
