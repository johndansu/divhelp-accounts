import fontkit from '@pdf-lib/fontkit';
import type { ColumnKind, ReportTable, ReportView } from '@divhelp/reports';
import { grayscale, PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';
import { contactLine, type School } from '../local/receipts.js';
import { formatMoment } from '../ui/dates.js';
import { alignsRight, cellText } from './report-cells.js';
import regularUrl from './fonts/IBMPlexSans-Regular.woff2?url';
import semiBoldUrl from './fonts/IBMPlexSans-SemiBold.woff2?url';

// A report as a PDF, made on the device so it works offline and shares on WhatsApp
// (docs/09 §1): A4, landscape when a table is wide, the letterhead, the report's name and
// filters, each table with its totals, and "Page 1 of 3" at the foot of every page.

const PORTRAIT = { width: 595.28, height: 841.89 };
const MARGIN = 40;
const SIZE = 9;
const ROW = 14;
const BLACK = grayscale(0);
const GREY = grayscale(0.4);

async function bytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('A file for the PDF could not be loaded.');
  return response.arrayBuffer();
}

/** Shortens text to fit the column, ending in "…". */
function fit(text: string, font: PDFFont, width: number): string {
  if (font.widthOfTextAtSize(text, SIZE) <= width) return text;
  let cut = text;
  while (cut.length > 1 && font.widthOfTextAtSize(`${cut}…`, SIZE) > width) cut = cut.slice(0, -1);
  return `${cut}…`;
}

export async function reportPdf(
  view: ReportView,
  school: School,
  printedBy: string,
): Promise<Blob> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const [regularBytes, boldBytes] = await Promise.all([bytes(regularUrl), bytes(semiBoldUrl)]);
  const regular = await doc.embedFont(regularBytes);
  const bold = await doc.embedFont(boldBytes);
  doc.setTitle(`${view.title}, ${view.period}`);
  doc.setAuthor(school.name);
  doc.setCreator('Divhelp Accounts');

  const wide = view.tables.some((table) => table.columns.length > 6);
  const size = wide ? { width: PORTRAIT.height, height: PORTRAIT.width } : PORTRAIT;
  const usable = size.width - MARGIN * 2;
  const pages: PDFPage[] = [];
  let page = doc.addPage([size.width, size.height]);
  pages.push(page);
  let y = size.height - MARGIN;

  const write = (text: string, x: number, font: PDFFont, textSize = SIZE, color = BLACK) =>
    page.drawText(text, { x, y, size: textSize, font, color });
  const newPage = () => {
    page = doc.addPage([size.width, size.height]);
    pages.push(page);
    y = size.height - MARGIN;
  };

  // Letterhead, then the report's name and what it shows.
  write(school.name, MARGIN, bold, 13);
  y -= 15;
  for (const line of [...school.addresses, contactLine(school)].filter(Boolean)) {
    write(line, MARGIN, regular, SIZE, GREY);
    y -= 12;
  }
  y -= 10;
  write(view.title, MARGIN, bold, 14);
  const periodWidth = bold.widthOfTextAtSize(view.period, 11);
  page.drawText(view.period, {
    x: size.width - MARGIN - periodWidth,
    y,
    size: 11,
    font: bold,
    color: BLACK,
  });
  y -= 16;
  if (view.filters.length > 0) {
    write(`Showing: ${view.filters.join(' · ')}`, MARGIN, regular, SIZE, GREY);
    y -= 14;
  }

  const drawTable = (table: ReportTable) => {
    const count = Math.max(1, table.columns.length);
    // The first column takes the rest: names are the longest text.
    const other = count === 1 ? usable : Math.min(110, (usable * 0.6) / (count - 1));
    const widths = table.columns.map((_, index) =>
      index === 0 ? usable - other * (count - 1) : other,
    );
    const xs = widths.map((_, index) => MARGIN + widths.slice(0, index).reduce((a, b) => a + b, 0));
    const drawRow = (cells: readonly string[], kinds: readonly ColumnKind[], font: PDFFont) => {
      cells.forEach((text, index) => {
        const width = (widths[index] ?? 0) - 6;
        const shown = fit(text, font, width);
        const x = alignsRight(kinds[index] ?? 'text')
          ? (xs[index] ?? 0) + (widths[index] ?? 0) - 3 - font.widthOfTextAtSize(shown, SIZE)
          : (xs[index] ?? 0);
        page.drawText(shown, { x, y, size: SIZE, font, color: BLACK });
      });
      y -= ROW;
    };
    const header = () => {
      drawRow(
        table.columns.map((column) => column.label),
        table.columns.map((column) => column.kind),
        bold,
      );
      page.drawLine({
        start: { x: MARGIN, y: y + ROW - 3 },
        end: { x: size.width - MARGIN, y: y + ROW - 3 },
        thickness: 0.5,
        color: GREY,
      });
    };
    const kinds = table.columns.map((column) => column.kind);
    const room = () => {
      if (y < MARGIN + ROW * 2) {
        newPage();
        header();
      }
    };
    if (y < MARGIN + ROW * 4) newPage();
    if (table.heading !== undefined) {
      write(table.heading, MARGIN, bold, 11);
      y -= 16;
    }
    if (table.rows.length === 0 && (table.totals?.length ?? 0) === 0) {
      write(table.empty ?? 'Nothing to show.', MARGIN, regular);
      y -= ROW;
    } else {
      header();
      for (const row of table.rows) {
        room();
        drawRow(
          row.map((cell, index) => cellText(cell, kinds[index] ?? 'text')),
          kinds,
          regular,
        );
      }
      for (const row of table.totals ?? []) {
        room();
        page.drawLine({
          start: { x: MARGIN, y: y + ROW - 3 },
          end: { x: size.width - MARGIN, y: y + ROW - 3 },
          thickness: 0.5,
          color: BLACK,
        });
        drawRow(
          row.map((cell, index) => cellText(cell, index === 0 ? 'text' : (kinds[index] ?? 'text'))),
          kinds,
          bold,
        );
      }
    }
    if (table.note !== undefined) {
      room();
      write(fit(table.note, regular, usable), MARGIN, regular, SIZE, GREY);
      y -= ROW;
    }
    y -= 10;
  };
  view.tables.forEach(drawTable);

  if (y < MARGIN + ROW) newPage();
  write(
    `Printed on ${formatMoment(new Date().toISOString())} by ${printedBy}`,
    MARGIN,
    regular,
    SIZE,
    GREY,
  );
  pages.forEach((each, index) => {
    const label = `Page ${index + 1} of ${pages.length}`;
    const width = regular.widthOfTextAtSize(label, 8);
    each.drawText(label, {
      x: size.width - MARGIN - width,
      y: MARGIN / 2,
      size: 8,
      font: regular,
      color: GREY,
    });
  });
  const saved = await doc.save();
  return new Blob([saved as BlobPart], { type: 'application/pdf' });
}
