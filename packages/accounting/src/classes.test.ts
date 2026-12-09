import { describe, expect, it } from 'vitest';
import { promotionLoop, studentsWithoutArm, type ClassForRules } from './classes.js';

// Rules §9 (John, 9 Dec 2026): Year 10 has the arms of Year 11 and 12. Students in a class with
// no arm at a level that has arms are not sorted yet, and no term starts until they are.

const klass = (
  id: string,
  name: string,
  arm: string | null,
  nextClassId: string | null,
  isActive = true,
): ClassForRules => ({ id, name, arm, nextClassId, isActive });

const CLASSES = [
  klass('y9', 'Year 9', null, 'y10'),
  klass('y10', 'Year 10', null, null),
  klass('y10a', 'Year 10', 'Arts', 'y11a'),
  klass('y10s', 'Year 10', 'Science', 'y11s'),
  klass('y11a', 'Year 11', 'Arts', null),
  klass('y11s', 'Year 11', 'Science', null),
  klass('g5', 'Grade 5', null, 'y7'),
  klass('y7', 'Year 7', null, 'y8'),
];

describe('studentsWithoutArm', () => {
  it('counts the active students in a no-arm class at a level that has arms', () => {
    const students = [
      { classId: 'y10', status: 'active' as const },
      { classId: 'y10', status: 'active' as const },
      { classId: 'y10', status: 'withdrawn' as const },
      { classId: 'y10a', status: 'active' as const },
      { classId: 'y9', status: 'active' as const },
      { classId: 'g5', status: 'active' as const },
    ];
    expect(studentsWithoutArm(students, CLASSES)).toEqual([{ classId: 'y10', students: 2 }]);
  });

  it('matches the level by name whatever the case or spacing', () => {
    const classes = [klass('a', ' year 10 ', null, null), klass('b', 'Year 10', 'Arts', null)];
    expect(studentsWithoutArm([{ classId: 'a', status: 'active' }], classes)).toEqual([
      { classId: 'a', students: 1 },
    ]);
  });

  it('ignores arms that are no longer in use, and a level with no arms at all', () => {
    const classes = [
      klass('y10', 'Year 10', null, null),
      klass('y10a', 'Year 10', 'Arts', null, false),
      klass('y8', 'Year 8', null, null),
    ];
    const students = [
      { classId: 'y10', status: 'active' as const },
      { classId: 'y8', status: 'active' as const },
    ];
    expect(studentsWithoutArm(students, classes)).toEqual([]);
  });

  it('lists each unsorted class once, in the order the classes come', () => {
    const classes = [
      klass('j1', 'JSS 1', null, null),
      klass('j1a', 'JSS 1', 'A', null),
      klass('y10', 'Year 10', null, null),
      klass('y10a', 'Year 10', 'Arts', null),
    ];
    const students = ['y10', 'j1', 'y10'].map((classId) => ({
      classId,
      status: 'active' as const,
    }));
    expect(studentsWithoutArm(students, classes)).toEqual([
      { classId: 'j1', students: 1 },
      { classId: 'y10', students: 2 },
    ]);
  });
});

describe('promotionLoop', () => {
  it('is empty when every chain ends in a final year', () => {
    expect(promotionLoop(CLASSES)).toEqual([]);
  });

  it('names the classes that move up into each other for ever', () => {
    const classes = [
      klass('a', 'Year 7', null, 'b'),
      klass('b', 'Year 8', null, 'c'),
      klass('c', 'Year 9', null, 'a'),
      klass('d', 'Grade 5', null, 'a'),
    ];
    expect(promotionLoop(classes)).toEqual(['a', 'b', 'c']);
  });

  it('catches a class that moves up into itself', () => {
    expect(promotionLoop([klass('a', 'Year 7', null, 'a')])).toEqual(['a']);
  });

  it('treats a next class that is not in the list as the end of the chain', () => {
    expect(promotionLoop([klass('a', 'Year 7', null, 'gone')])).toEqual([]);
  });
});
