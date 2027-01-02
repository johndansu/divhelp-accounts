import { PARENT_SHEET_COLUMNS, parentSheetRows, type ParentSheetStudent } from '@divhelp/shared';
import { downloadCsv } from './csv.js';

// docs/04 A1 Parent details (John, 2 Jan 2027): the list of students with no parent details,
// with empty columns for the office to fill in and bring back.

const fileName = (which: string, extension: string) => `Parent details, ${which}.${extension}`;

/** "Parent details, JSS 1.xlsx", made in the browser. */
export async function downloadParentList(
  students: readonly ParentSheetStudent[],
  which: string,
): Promise<void> {
  // Loaded only when someone downloads it, so the app starts as fast as before.
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const [header, ...rows] = parentSheetRows(students);
  await writeXlsxFile(
    [
      (header ?? []).map((heading) => ({ value: heading, fontWeight: 'bold' as const })),
      // Text cells, so Excel keeps a phone's leading 0 and the admission number as written.
      ...rows.map((row) => row.map((value) => ({ value, type: String }))),
    ],
    {
      sheet: 'Parents',
      columns: PARENT_SHEET_COLUMNS.map((column) => ({
        width: column.field === 'studentName' || column.field === 'guardianName' ? 28 : 18,
      })),
    },
  ).toFile(fileName(which, 'xlsx'));
}

/** "Parent details, JSS 1.csv". */
export function downloadParentListCsv(
  students: readonly ParentSheetStudent[],
  which: string,
): void {
  downloadCsv(parentSheetRows(students), fileName(which, 'csv'));
}
