import { STUDENT_SHEET_COLUMNS } from '@divhelp/shared';
import type { SheetData } from 'write-excel-file/browser';
import { downloadCsv } from './csv.js';

// docs/04 A1 Add from a sheet (John, 9 Dec 2026): the empty sheet to fill in, as Excel or CSV.
// Only the column names: an example row would be added as a student if it were left in.

/** The column names, with "(optional)" after those a row may leave empty. */
export const templateHeadings = (): string[] =>
  STUDENT_SHEET_COLUMNS.map((column) =>
    column.required ? column.heading : `${column.heading} (optional)`,
  );

export function studentTemplateSheet(): SheetData {
  // A phone Excel stores as a number loses its leading 0; the reader puts it back.
  return [templateHeadings().map((heading) => ({ value: heading, fontWeight: 'bold' }))];
}

/** "Students to add.xlsx", made in the browser. */
export async function downloadStudentTemplate(): Promise<void> {
  // Loaded only when someone downloads it, so the app starts as fast as before.
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  await writeXlsxFile(studentTemplateSheet(), {
    sheet: 'Students',
    columns: STUDENT_SHEET_COLUMNS.map((column) => ({
      width: column.field === 'admissionNo' || column.field === 'guardianName' ? 22 : 16,
    })),
  }).toFile('Students to add.xlsx');
}

/** "Students to add.csv". */
export function downloadStudentTemplateCsv(): void {
  downloadCsv([templateHeadings()], 'Students to add.csv');
}
