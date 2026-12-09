import { z } from 'zod';
import { formatNaira, kobo } from './money.js';
import { COLLEGE, PRIMARY_SCHOOL } from './schools.js';

/**
 * The import from the old system (docs/07-migration-mapping.md): reading the old system's
 * lists, cleaning them and finding every problem. Pure functions, so the Admin's PC shows the
 * same result the server works out, and the same files always give the same result.
 */

export type ImportKind = 'students' | 'discounts' | 'balances';

export interface ImportRow {
  /** The row as Excel shows it, for problem messages. */
  readonly row: number;
  readonly cells: readonly string[];
}

/** One file's list: the header row, the students' rows and the total row if it has one. */
export interface ImportTable {
  readonly header: readonly string[];
  readonly rows: readonly ImportRow[];
  readonly total: ImportRow | null;
}

export interface ImportFile {
  readonly id: string;
  readonly kind: ImportKind;
  readonly fileName: string;
  readonly table: ImportTable;
}

// ── Reading a sheet ──────────────────────────────────────────────────────────────────────

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The list in one sheet (docs/07 §1): the heading lines above the header row starting `Sn`
 * are skipped, the rows run to the first blank row, and a row saying TOTAL is the total.
 * Null when there is no `Sn` row.
 */
export function tableFromSheet(sheet: readonly (readonly string[])[]): ImportTable | null {
  const at = sheet.findIndex((cells) => squash(cells[0] ?? '') === 'sn');
  if (at === -1) return null;
  const header = trimEnd((sheet[at] as readonly string[]).map((cell) => cell.trim()));
  const rows: ImportRow[] = [];
  let total: ImportRow | null = null;
  for (let index = at + 1; index < sheet.length; index += 1) {
    const cells = (sheet[index] as readonly string[]).map((cell) => cell.trim());
    if (cells.some((cell) => /^total\b/i.test(cell))) {
      total = { row: index + 1, cells: trimEnd(cells) };
      break;
    }
    if (cells.every((cell) => cell === '')) {
      // A blank row ends the list, unless only the total follows it.
      const rest = sheet.slice(index + 1).find((next) => next.some((cell) => cell.trim() !== ''));
      if (rest && rest.some((cell) => /^total\b/i.test(cell.trim()))) continue;
      break;
    }
    rows.push({ row: index + 1, cells: trimEnd(cells) });
  }
  return { header, rows, total };
}

function trimEnd(cells: readonly string[]): string[] {
  const out = [...cells];
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out;
}

// ── Columns ──────────────────────────────────────────────────────────────────────────────

export type ImportField =
  | 'surname'
  | 'firstName'
  | 'gender'
  | 'className'
  | 'status'
  | 'billType'
  | 'school'
  | 'admissionNo'
  | 'discount'
  | 'discountType';

interface FieldRule {
  readonly label: string;
  readonly required: boolean;
  /** Headings the old system uses for it, compared without case, spaces or signs. */
  readonly headings: readonly string[];
}

const FIELD: Record<ImportField, FieldRule> = {
  surname: { label: 'Surname', required: true, headings: ['Surname', 'Last name'] },
  firstName: { label: 'First name', required: true, headings: ['First Name', 'Other names'] },
  gender: { label: 'Gender', required: true, headings: ['Gender', 'Sex'] },
  className: { label: 'Class', required: true, headings: ['Class'] },
  status: { label: 'Status', required: true, headings: ['Status'] },
  billType: { label: 'School bill type', required: false, headings: ['School Bill Type'] },
  school: { label: 'School', required: false, headings: ['School'] },
  admissionNo: {
    label: 'Admission number',
    required: false,
    headings: ['Admission number', 'Admission no', 'Reg no', 'Registration number'],
  },
  discount: { label: 'Discount', required: true, headings: ['Discount (=N=)', 'Discount'] },
  discountType: { label: 'Discount type', required: false, headings: ['Discount type'] },
};

export const IMPORT_FIELDS: Readonly<Record<ImportKind, readonly ImportField[]>> = {
  students: [
    'surname',
    'firstName',
    'gender',
    'className',
    'status',
    'billType',
    'school',
    'admissionNo',
  ],
  discounts: ['surname', 'firstName', 'className', 'status', 'discount', 'discountType'],
  // docs/07 §7: added when the balances file arrives.
  balances: [],
};

export const fieldLabel = (field: ImportField): string => FIELD[field].label;
export const fieldRequired = (field: ImportField): boolean => FIELD[field].required;

/** Which column heading each field is read from; null when the file has no such column. */
export type ImportMapping = Partial<Record<ImportField, string | null>>;

/**
 * The columns for a file: the saved mapping where its heading is in this file (docs/07 §8),
 * otherwise the old system's own heading.
 */
export function guessMapping(
  kind: ImportKind,
  header: readonly string[],
  saved: ImportMapping = {},
): ImportMapping {
  const has = (heading: string | null | undefined): heading is string =>
    heading != null && header.some((cell) => squash(cell) === squash(heading));
  const mapping: ImportMapping = {};
  for (const field of IMPORT_FIELDS[kind]) {
    const remembered = saved[field];
    if (has(remembered)) {
      mapping[field] = header.find((cell) => squash(cell) === squash(remembered)) as string;
      continue;
    }
    const heading = FIELD[field].headings.find((name) => has(name));
    mapping[field] = heading
      ? (header.find((cell) => squash(cell) === squash(heading)) as string)
      : null;
  }
  return mapping;
}

// ── The school's classes (docs/07 §2) ────────────────────────────────────────────────────

export interface SchoolClass {
  /** The old system's name, as in its files. */
  readonly oldName: string;
  readonly name: string;
  readonly arm: string | null;
  readonly schoolId: string;
  readonly levelOrder: number;
  /** The class's key in the next level, or null for the final year. */
  readonly next: string | null;
}

const ARMS = ['Arts', 'Commercial', 'Science'] as const;

/** Toddler 1 to Year 12, as in the old system (John, 9 Dec 2026). */
export const SCHOOL_CLASSES: readonly SchoolClass[] = (() => {
  const plain: [string, string][] = [
    ['Toddler 1', PRIMARY_SCHOOL.id],
    ['Toddler 2', PRIMARY_SCHOOL.id],
    ['Nursery 1', PRIMARY_SCHOOL.id],
    ['Nursery 2', PRIMARY_SCHOOL.id],
    ['Grade 1', PRIMARY_SCHOOL.id],
    ['Grade 2', PRIMARY_SCHOOL.id],
    ['Grade 3', PRIMARY_SCHOOL.id],
    ['Grade 4', PRIMARY_SCHOOL.id],
    ['Grade 5', PRIMARY_SCHOOL.id],
    ['Year 7', COLLEGE.id],
    ['Year 8', COLLEGE.id],
    ['Year 9', COLLEGE.id],
  ];
  const classes: SchoolClass[] = plain.map(([name, schoolId], index) => ({
    oldName: name.toUpperCase(),
    name,
    arm: null,
    schoolId,
    levelOrder: index + 1,
    next: plain[index + 1]?.[0] ?? 'Year 10',
  }));
  // John, 9 Dec 2026: Year 10 has the same arms as Year 11 and 12. The old system keeps one
  // combined Year 10, so those students come in to "Year 10" with no arm and an Admin moves
  // each to an arm on the Classes screen, before the next First Term promotes anyone.
  classes.push({
    oldName: 'YEAR 10 COMBINE CLASS',
    name: 'Year 10',
    arm: null,
    schoolId: COLLEGE.id,
    levelOrder: 13,
    next: null,
  });
  for (const arm of ARMS) {
    classes.push({
      oldName: `YEAR 10 ${arm.toUpperCase()}`,
      name: 'Year 10',
      arm,
      schoolId: COLLEGE.id,
      levelOrder: 13,
      next: `Year 11 ${arm}`,
    });
  }
  for (const arm of ARMS) {
    classes.push({
      oldName: `YEAR 11 ${arm.toUpperCase()}`,
      name: 'Year 11',
      arm,
      schoolId: COLLEGE.id,
      levelOrder: 14,
      next: `Year 12 ${arm}`,
    });
  }
  for (const arm of ARMS) {
    classes.push({
      oldName: `YEAR 12 ${arm.toUpperCase()}`,
      name: 'Year 12',
      arm,
      schoolId: COLLEGE.id,
      levelOrder: 15,
      next: null,
    });
  }
  return classes;
})();

/** "Year 11 Arts", "Grade 3": how the app writes a class with its arm. */
export const classKey = (schoolClass: Pick<SchoolClass, 'name' | 'arm'>): string =>
  schoolClass.arm ? `${schoolClass.name} ${schoolClass.arm}` : schoolClass.name;

const BY_OLD_NAME = new Map(
  SCHOOL_CLASSES.map((schoolClass) => [squash(schoolClass.oldName), schoolClass]),
);

export function schoolClassFor(oldName: string): SchoolClass | null {
  return BY_OLD_NAME.get(squash(oldName)) ?? null;
}

// ── Cleaning ─────────────────────────────────────────────────────────────────────────────

/** ADEYEMI → Adeyemi, TUNDE-ISIAKA → Tunde-Isiaka, O'NEIL → O'Neil. An initial stays "E.". */
export function nameCase(text: string): string {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) =>
      word
        .toLowerCase()
        .split(/([-'])/)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(''),
    )
    .join(' ');
}

/** The first word is the first name; any other words are the middle name (docs/07 §3). */
export function splitFirstName(text: string): { firstName: string; middleName: string | null } {
  const [first = '', ...rest] = nameCase(text).split(' ');
  return { firstName: first, middleName: rest.length > 0 ? rest.join(' ') : null };
}

const NAIRA = /^(\d+)(?:\.(\d{1,2}))?$/;

/**
 * An amount in naira as the old system writes it ("11100.00", "533000", "1,500") to kobo. Read
 * from the digits, never through a decimal number type (CLAUDE.md rule 1). Null if unreadable.
 */
export function nairaCellToKobo(text: string): bigint | null {
  const plain = text
    .trim()
    .replace(/^₦\s*/, '')
    .replace(/,(?=\d{3}(\D|$))/g, '');
  const match = NAIRA.exec(plain);
  if (!match) return null;
  return BigInt(match[1] as string) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

const ADMISSION = /^(DHS|DHC)\/(\d{4})\/(\d{4,})$/;

// ── Checking ─────────────────────────────────────────────────────────────────────────────

export interface ImportProblem {
  readonly fileName: string;
  /** The row as Excel shows it; null for a problem with the whole file. */
  readonly row: number | null;
  readonly message: string;
}

/** Something the Admin confirms is right, such as two children with the same name. */
export interface ImportNotice {
  readonly message: string;
  readonly rows: readonly { fileName: string; row: number }[];
}

export interface CleanStudent {
  /** Surname, first name and class as written, to match the discount and balance rows. */
  readonly key: string;
  readonly fileName: string;
  readonly row: number;
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName: string | null;
  readonly gender: 'male' | 'female';
  readonly schoolClass: SchoolClass;
  /** Joined this session (NEW IN-TAKE): a number the app gives uses 2026 (docs/07 §6). */
  readonly newIntake: boolean;
  readonly admissionNo: string | null;
}

export interface CleanDiscount {
  readonly studentKey: string;
  readonly fileName: string;
  readonly row: number;
  readonly amountKobo: bigint;
  /** The discount type it comes across as, or null when it does not carry on (docs/07 §4). */
  readonly discountTypeId: string | null;
}

export interface LeftOut {
  readonly fileName: string;
  readonly row: number;
  readonly name: string;
  readonly className: string;
  readonly reason: string;
}

export interface ImportContext {
  /** Discount types set up in the app, to match the `Discount type` column. */
  readonly discountTypes: readonly { id: string; name: string; valueKind: 'percent' | 'fixed' }[];
  /** Admission numbers already in the app, current or old. */
  readonly admissionNumbersInUse: readonly string[];
}

export interface ImportCheck {
  readonly problems: readonly ImportProblem[];
  readonly notices: readonly ImportNotice[];
  readonly students: readonly CleanStudent[];
  readonly discounts: readonly CleanDiscount[];
  readonly leftOut: readonly LeftOut[];
}

const ONE_OFF = new Set(['', 'oneoff', 'once', 'thistermonly', 'none']);

/**
 * Cleans the files and lists every problem with its file and row (docs/07 §5). While there
 * is any problem nothing is imported. Files are read in name order, so the result never
 * depends on the order they were added in.
 */
export function checkImport(
  files: readonly ImportFile[],
  mappings: Readonly<Partial<Record<ImportKind, ImportMapping>>>,
  context: ImportContext,
): ImportCheck {
  const problems: ImportProblem[] = [];
  const notices: ImportNotice[] = [];
  const students: CleanStudent[] = [];
  const discounts: CleanDiscount[] = [];
  const leftOut: LeftOut[] = [];
  const ordered = [...files].sort(
    (a, b) => compare(a.kind, b.kind) || compare(a.fileName, b.fileName) || compare(a.id, b.id),
  );

  const reader = (file: ImportFile) => {
    const mapping = guessMapping(file.kind, file.table.header, mappings[file.kind]);
    const missing = IMPORT_FIELDS[file.kind].filter(
      (field) => FIELD[field].required && !mapping[field],
    );
    for (const field of missing) {
      problems.push({
        fileName: file.fileName,
        row: null,
        message: `No column is matched to ${FIELD[field].label}. Choose the column that holds it.`,
      });
    }
    const index = Object.fromEntries(
      Object.entries(mapping).map(([field, heading]) => [
        field,
        heading == null
          ? -1
          : file.table.header.findIndex((cell) => squash(cell) === squash(heading)),
      ]),
    ) as Record<ImportField, number | undefined>;
    const cell = (row: ImportRow, field: ImportField): string => {
      const at = index[field] ?? -1;
      return at === -1 ? '' : (row.cells[at] ?? '').trim();
    };
    return { ok: missing.length === 0, cell };
  };

  const keyOf = (surname: string, firstName: string, className: string): string =>
    [surname, firstName, className]
      .map((part) => part.trim().replace(/\s+/g, ' ').toUpperCase())
      .join('|');

  // Students first: discounts are matched to them.
  const byKey = new Map<string, CleanStudent[]>();
  const inactive = new Set<string>();
  const numbers = new Map<string, { fileName: string; row: number }>();
  const inUse = new Set(context.admissionNumbersInUse.map((number) => number.toUpperCase()));

  for (const file of ordered.filter((item) => item.kind === 'students')) {
    const { ok, cell } = reader(file);
    if (!ok) continue;
    for (const row of file.table.rows) {
      const at = (message: string) =>
        problems.push({ fileName: file.fileName, row: row.row, message });
      const surname = cell(row, 'surname');
      const first = cell(row, 'firstName');
      const oldClass = cell(row, 'className');
      const key = keyOf(surname, first, oldClass);
      const status = squash(cell(row, 'status'));
      if (status === 'inactive') {
        // John, 9 Dec 2026: students marked INACTIVE are not imported.
        inactive.add(key);
        leftOut.push({
          fileName: file.fileName,
          row: row.row,
          name: nameCase(`${surname} ${first}`),
          className: oldClass,
          reason: 'Marked INACTIVE in the old system',
        });
        continue;
      }
      if (status !== 'active') at(`Status "${cell(row, 'status')}". Use ACTIVE or INACTIVE.`);
      if (surname === '') at('The surname is empty.');
      if (first === '') at('The first name is empty.');
      const gender = squash(cell(row, 'gender'));
      if (gender !== 'male' && gender !== 'female') {
        at(`Gender "${cell(row, 'gender')}". Use MALE or FEMALE.`);
      }
      const schoolClass = schoolClassFor(oldClass);
      if (!schoolClass)
        at(`Class "${oldClass}" is not one of the school's classes. Correct the class.`);
      const school = squash(cell(row, 'school'));
      if (schoolClass && school !== '') {
        const expected = schoolClass.schoolId === COLLEGE.id ? 'college' : 'primary';
        if (school !== expected) {
          at(
            `${oldClass} is a ${expected === 'college' ? 'College' : 'Primary'} class but the row says ${cell(row, 'school')}.`,
          );
        }
      }
      let admissionNo: string | null =
        cell(row, 'admissionNo').toUpperCase().replace(/\s+/g, '') || null;
      if (admissionNo !== null) {
        const match = ADMISSION.exec(admissionNo);
        const prefix = schoolClass?.schoolId === COLLEGE.id ? 'DHC' : 'DHS';
        const earlier = numbers.get(admissionNo);
        if (!match) {
          at(`Admission number "${admissionNo}" does not follow the pattern DHS/2021/0065.`);
        } else if (schoolClass && match[1] !== prefix) {
          at(
            `Admission number ${admissionNo} is for the other school: ${oldClass} numbers start ${prefix}.`,
          );
        } else if (earlier) {
          at(
            `Admission number ${admissionNo} is also given to ${earlier.fileName} row ${earlier.row}.`,
          );
        } else if (inUse.has(admissionNo)) {
          at(`Admission number ${admissionNo} is already used in the app.`);
        }
        numbers.set(admissionNo, { fileName: file.fileName, row: row.row });
        if (!match) admissionNo = null;
      }
      if (
        !schoolClass ||
        (gender !== 'male' && gender !== 'female') ||
        surname === '' ||
        first === ''
      )
        continue;
      const { firstName, middleName } = splitFirstName(first);
      const student: CleanStudent = {
        key,
        fileName: file.fileName,
        row: row.row,
        lastName: nameCase(surname),
        firstName,
        middleName,
        gender,
        schoolClass,
        newIntake: squash(cell(row, 'billType')) === 'newintake',
        admissionNo,
      };
      students.push(student);
      byKey.set(key, [...(byKey.get(key) ?? []), student]);
    }
  }

  // The same child twice in one class cannot be told apart, so discounts cannot be matched.
  for (const [key, same] of byKey) {
    if (same.length < 2) continue;
    const [first, ...others] = same as [CleanStudent, ...CleanStudent[]];
    for (const other of others) {
      problems.push({
        fileName: other.fileName,
        row: other.row,
        message: `${key.split('|').slice(0, 2).join(' ')} is listed twice in ${first.schoolClass.oldName} (also row ${first.row}). Remove the extra row, or correct the name.`,
      });
    }
  }

  // docs/07 §5: no dates of birth, so the same name anywhere in the school is for the Admin
  // to confirm, not an error.
  const byName = new Map<string, CleanStudent[]>();
  for (const student of students) {
    const name = [student.lastName, student.firstName, student.middleName ?? '']
      .join(' ')
      .trim()
      .toUpperCase();
    byName.set(name, [...(byName.get(name) ?? []), student]);
  }
  for (const [name, same] of byName) {
    const classes = new Set(same.map((student) => classKey(student.schoolClass)));
    if (same.length > 1 && classes.size > 1) {
      notices.push({
        message: `${nameCase(name)} is in ${[...classes].join(' and ')}. Confirm these are different children.`,
        rows: same.map((student) => ({ fileName: student.fileName, row: student.row })),
      });
    }
  }
  for (const student of students) {
    if (student.lastName.includes(' ')) {
      notices.push({
        message: `The surname "${student.lastName}" has two words. Check the surname and first name are in the right columns.`,
        rows: [{ fileName: student.fileName, row: student.row }],
      });
    }
  }

  const typeByName = new Map(context.discountTypes.map((type) => [squash(type.name), type]));
  for (const file of ordered.filter((item) => item.kind === 'discounts')) {
    const { ok, cell } = reader(file);
    if (!ok) continue;
    let sum = 0n;
    let readable = true;
    for (const row of file.table.rows) {
      const at = (message: string) =>
        problems.push({ fileName: file.fileName, row: row.row, message });
      const written = cell(row, 'discount');
      const amountKobo = nairaCellToKobo(written);
      if (amountKobo === null) {
        readable = false;
        at(`Discount "${written}" cannot be read. Use an amount such as 11100.00.`);
        continue;
      }
      sum += amountKobo;
      const key = keyOf(cell(row, 'surname'), cell(row, 'firstName'), cell(row, 'className'));
      if (inactive.has(key)) continue;
      const matches = byKey.get(key) ?? [];
      if (matches.length === 0) {
        at(
          `No student ${cell(row, 'surname')} ${cell(row, 'firstName')} in ${cell(row, 'className')} in the student lists. Correct the name or class, or add the student to a list.`,
        );
        continue;
      }
      if (amountKobo === 0n) continue;
      const typed = cell(row, 'discountType');
      let discountTypeId: string | null = null;
      if (!ONE_OFF.has(squash(typed))) {
        const type = typeByName.get(squash(typed));
        if (!type) {
          at(
            `Discount type "${typed}" is not set up. Add it in Setup, Discount types, or correct it.`,
          );
        } else if (type.valueKind !== 'fixed') {
          at(
            `${type.name} is a percentage in Setup, but the old report gives naira. Choose a type that is a fixed amount.`,
          );
        } else {
          discountTypeId = type.id;
        }
      }
      discounts.push({
        studentKey: key,
        fileName: file.fileName,
        row: row.row,
        amountKobo,
        discountTypeId,
      });
    }
    const stated = file.table.total
      ? [...file.table.total.cells]
          .reverse()
          .map(nairaCellToKobo)
          .find((value) => value !== null)
      : undefined;
    if (readable && stated != null && stated !== sum) {
      problems.push({
        fileName: file.fileName,
        row: file.table.total?.row ?? null,
        message: `The rows add up to ${formatNaira(kobo(sum))} but the total row says ${formatNaira(kobo(stated))}. Check the amounts.`,
      });
    }
  }
  const twice = new Map<string, CleanDiscount>();
  for (const discount of discounts) {
    const earlier = twice.get(discount.studentKey);
    if (earlier) {
      problems.push({
        fileName: discount.fileName,
        row: discount.row,
        message: `This student already has a discount in ${earlier.fileName} row ${earlier.row}. Keep one row.`,
      });
    }
    twice.set(discount.studentKey, discount);
  }

  problems.sort(
    (a, b) =>
      compare(a.fileName, b.fileName) ||
      (a.row ?? 0) - (b.row ?? 0) ||
      compare(a.message, b.message),
  );
  return { problems, notices, students, discounts, leftOut };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ── Verification ─────────────────────────────────────────────────────────────────────────

export interface ClassCount {
  readonly className: string;
  readonly schoolId: string;
  readonly students: number;
  readonly withDiscount: number;
  /** Every discount in the old report for the class, carried on or not. */
  readonly discountKobo: bigint;
  /** The discounts that come across (docs/07 §4). */
  readonly carriedKobo: bigint;
}

/** Per class, in the school's order: what the old files say, to check by hand (docs/07 §7). */
export function classCounts(check: ImportCheck): ClassCount[] {
  return SCHOOL_CLASSES.map((schoolClass) => {
    const inClass = check.students.filter((student) => student.schoolClass === schoolClass);
    const keys = new Set(inClass.map((student) => student.key));
    const discounts = check.discounts.filter((discount) => keys.has(discount.studentKey));
    return {
      className: classKey(schoolClass),
      schoolId: schoolClass.schoolId,
      students: inClass.length,
      withDiscount: discounts.length,
      discountKobo: discounts.reduce((total, discount) => total + discount.amountKobo, 0n),
      carriedKobo: discounts
        .filter((discount) => discount.discountTypeId !== null)
        .reduce((total, discount) => total + discount.amountKobo, 0n),
    };
  }).filter((row) => row.students > 0);
}

/**
 * Students to check by hand (PRD: 20 picked at random). Picked by a seed, so the same run
 * shows the same students each time it is opened.
 */
export function spotCheck<T extends { key: string }>(
  items: readonly T[],
  seed: string,
  count = 20,
): T[] {
  const score = (key: string): number => {
    let hash = 2166136261;
    for (const char of `${seed}|${key}`) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return hash;
  };
  return [...items]
    .map((item) => ({ item, at: score(item.key) }))
    .sort((a, b) => a.at - b.at || compare(a.item.key, b.item.key))
    .slice(0, count)
    .map(({ item }) => item);
}

// ── Requests ─────────────────────────────────────────────────────────────────────────────

const importRow = z.object({
  row: z.number().int().min(1),
  cells: z.array(z.string().max(500)).max(80),
});

/** One file, as the Admin's PC read it (docs/07 §1). */
export const importFileRequest = z.object({
  kind: z.enum(['students', 'discounts']),
  fileName: z.string().trim().min(1).max(200),
  table: z.object({
    header: z.array(z.string().max(200)).min(1).max(80),
    rows: z.array(importRow).max(5000),
    total: importRow.nullable(),
  }),
});
export type ImportFileRequest = z.infer<typeof importFileRequest>;

const IMPORT_FIELD_NAMES = [
  'surname',
  'firstName',
  'gender',
  'className',
  'status',
  'billType',
  'school',
  'admissionNo',
  'discount',
  'discountType',
] as const satisfies readonly ImportField[];

export const importMappingRequest = z.object({
  kind: z.enum(['students', 'discounts']),
  columns: z.partialRecord(z.enum(IMPORT_FIELD_NAMES), z.string().max(200).nullable()),
});

/** The Admin's sign-off (docs/07 §8). */
export const importSignRequest = z.object({
  // docs/07 §6: the year in numbers the app gives regular students.
  numberYear: z.number().int().min(1990).max(2100),
  noticesChecked: z.literal(true),
});
