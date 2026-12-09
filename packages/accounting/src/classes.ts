import type { StudentStatus } from './terms.js';

/** A class as the rules about classes see it. */
export interface ClassForRules {
  readonly id: string;
  readonly name: string;
  readonly arm: string | null;
  /** Empty for the final year: promotion graduates the student instead (rules §9). */
  readonly nextClassId: string | null;
  readonly isActive: boolean;
}

const levelKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Rules §9 (John, 9 Dec 2026): a class with no arm, at a level where classes in use have arms
 * (the old system's combined Year 10), holds students who are not sorted yet. No term starts
 * while one has an active student, so their bills use their arm's fees and nobody is marked
 * graduated for being in a class with no next class.
 */
export function studentsWithoutArm(
  students: readonly { classId: string; status: StudentStatus }[],
  classes: readonly ClassForRules[],
): { classId: string; students: number }[] {
  const armed = new Set(
    classes.filter((row) => row.isActive && row.arm !== null).map((row) => levelKey(row.name)),
  );
  const waiting = classes.filter((row) => row.arm === null && armed.has(levelKey(row.name)));
  return waiting
    .map((row) => ({
      classId: row.id,
      students: students.filter(
        (student) => student.status === 'active' && student.classId === row.id,
      ).length,
    }))
    .filter((row) => row.students > 0);
}

/**
 * The classes that move up into each other for ever, in the order first met; empty when
 * every chain ends in a final year. Promotion must always end (rules §9).
 */
export function promotionLoop(classes: readonly ClassForRules[]): string[] {
  const next = new Map(classes.map((row) => [row.id, row.nextClassId]));
  for (const start of classes) {
    const seen: string[] = [];
    let at: string | null | undefined = start.id;
    while (at !== null && at !== undefined && !seen.includes(at)) {
      seen.push(at);
      at = next.get(at);
    }
    if (at !== null && at !== undefined) return seen.slice(seen.indexOf(at));
  }
  return [];
}
