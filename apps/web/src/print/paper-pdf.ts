import fontkit from '@pdf-lib/fontkit';
import {
  degrees,
  grayscale,
  PDFDocument,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from 'pdf-lib';
import { contactLine } from '../local/receipts.js';
import type { Paper, PaperPart, PaperRow } from './paper.js';
import regularUrl from './fonts/IBMPlexSans-Regular.ttf?url';
import semiBoldUrl from './fonts/IBMPlexSans-SemiBold.ttf?url';

// The PDF side of the shared template (docs/10 §1): the same parts PaperSheet prints, in the
// same order and the same words, made on the device so it works offline (docs/05 §8: A4,
// black and one grey, IBM Plex Sans 11 pt). Loaded only when someone asks for a PDF.

const PORTRAIT = { width: 595.28, height: 841.89 };
const MARGIN = 56;
const BODY = 11;
const SMALL = 9;
/** Space between a column of figures and the words after it. */
const GAP = 10;
/** The crest's largest side: 32 mm, as on the printed papers (John, 2 Jan 2027: bigger). */
const CREST = 91;
/** The school's name in the letterhead, and the step between the small lines under it. */
const SCHOOL = 18;
const HEAD_LINE = 12;
/** The motto under the name, as on the printed papers. */
const MOTTO = 10;
const BLACK = grayscale(0);
const GREY = grayscale(0.4);

async function bytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('A file for the PDF could not be loaded.');
  return response.arrayBuffer();
}

const isHeading = (row: PaperRow): row is { readonly heading: string } => !Array.isArray(row);

/**
 * Draws the papers into one PDF, each starting on its own page. `texts` is every string it
 * drew, so a test can check the PDF says what the printout says.
 */
export async function papersPdf(
  papers: readonly Paper[],
  title: string,
): Promise<{ blob: Blob; texts: string[] }> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const [regularBytes, boldBytes] = await Promise.all([bytes(regularUrl), bytes(semiBoldUrl)]);
  // Subsetting writes a plain TrueType font into the PDF: viewers cannot read the WOFF2 files
  // themselves, and the PDF for WhatsApp stays small.
  const regular = await doc.embedFont(regularBytes, { subset: true });
  const bold = await doc.embedFont(boldBytes, { subset: true });
  doc.setTitle(title);
  doc.setAuthor(papers[0]?.school.name ?? 'Divhelp Accounts');
  doc.setCreator('Divhelp Accounts');
  const texts: string[] = [];
  const crests = new Map<string, PDFImage>();

  for (const paper of papers) {
    const size =
      paper.landscape === true ? { width: PORTRAIT.height, height: PORTRAIT.width } : PORTRAIT;
    const right = size.width - MARGIN;
    const usable = right - MARGIN;
    const pages: PDFPage[] = [];
    let page = doc.addPage([size.width, size.height]);
    pages.push(page);
    let y = size.height - MARGIN;

    const draw = (text: string, x: number, font: PDFFont, textSize = BODY, color = BLACK) => {
      if (text === '') return;
      texts.push(text);
      page.drawText(text, { x, y, size: textSize, font, color });
    };
    const drawRight = (text: string, edge: number, font: PDFFont, textSize = BODY, color = BLACK) =>
      draw(text, edge - font.widthOfTextAtSize(text, textSize), font, textSize, color);
    const rule = (thickness = 0.5, color = GREY) =>
      page.drawLine({ start: { x: MARGIN, y }, end: { x: right, y }, thickness, color });
    const room = (needed: number) => {
      if (y - needed >= MARGIN + 24) return false;
      page = doc.addPage([size.width, size.height]);
      pages.push(page);
      y = size.height - MARGIN;
      return true;
    };
    /** Wraps a sentence to the width, so a long note is never cut off. */
    const wrap = (text: string, font: PDFFont, textSize: number, width: number): string[] => {
      const lines: string[] = [];
      let line = '';
      for (const word of text.split(' ')) {
        const next = line === '' ? word : `${line} ${word}`;
        if (font.widthOfTextAtSize(next, textSize) > width && line !== '') {
          lines.push(line);
          line = word;
        } else {
          line = next;
        }
      }
      if (line !== '') lines.push(line);
      return lines;
    };

    // The letterhead: the crest beside the name, motto, sites, phone and email.
    const school = paper.school;
    let textX = MARGIN;
    let crestBottom = y;
    let crestHeight = 0;
    if (school.logoUrl !== null) {
      let crest = crests.get(school.logoUrl);
      if (crest === undefined) {
        crest = await doc.embedPng(await bytes(school.logoUrl));
        crests.set(school.logoUrl, crest);
      }
      const fit = crest.scaleToFit(CREST, CREST);
      crestHeight = fit.height;
      crestBottom = y - fit.height;
      page.drawImage(crest, { x: MARGIN, y: crestBottom, width: fit.width, height: fit.height });
      textX = MARGIN + fit.width + 14;
    }
    // The words sit level with the middle of the crest: the name large, the motto in black as
    // printed (10 pt), the sites and contacts small and grey (docs/10 §1).
    const headLines = [...school.addresses, contactLine(school)].filter(Boolean);
    const block = SCHOOL + 4 + (school.motto === '' ? 0 : MOTTO + 3) + headLines.length * HEAD_LINE;
    y -= Math.max(0, (crestHeight - block) / 2) + SCHOOL - 3;
    draw(school.name, textX, bold, SCHOOL);
    y -= 4;
    if (school.motto !== '') {
      y -= MOTTO + 3;
      draw(school.motto, textX, regular, MOTTO);
    }
    for (const line of headLines) {
      y -= HEAD_LINE;
      draw(line, textX, regular, SMALL, GREY);
    }
    y = Math.min(y, crestBottom) - 16;
    rule(1);

    y -= 28;
    draw(paper.title, MARGIN, bold, 14);
    drawRight(paper.right, right, bold, 14);
    y -= 10;

    const drawPart = (part: PaperPart) => {
      if (part.kind === 'facts') {
        const labelWidth =
          Math.max(...part.pairs.map(([label]) => regular.widthOfTextAtSize(label, BODY)), 0) + 24;
        for (const [label, value] of part.pairs) {
          room(20);
          y -= 20;
          draw(label, MARGIN, regular, BODY, GREY);
          draw(value, MARGIN + labelWidth, regular, BODY);
        }
        y -= 10;
        return;
      }
      if (part.kind === 'amount') {
        room(48);
        y -= 28;
        draw(
          part.label,
          MARGIN,
          bold,
          part.grey === true ? BODY : 12,
          part.grey === true ? GREY : BLACK,
        );
        drawRight(
          part.amount,
          right,
          bold,
          part.grey === true ? BODY : 20,
          part.grey === true ? GREY : BLACK,
        );
        if (part.words !== undefined) {
          for (const line of wrap(part.words, regular, BODY, usable)) {
            y -= 16;
            draw(line, MARGIN, regular, BODY);
          }
        }
        y -= 6;
        return;
      }
      if (part.kind === 'text') {
        for (const line of wrap(part.text, regular, BODY, usable)) {
          room(16);
          y -= 16;
          draw(line, MARGIN, regular, BODY, part.grey === true ? GREY : BLACK);
        }
        y -= 6;
        return;
      }

      // A table: each column as wide as its widest cell, and the first takes what is left,
      // so nothing is cut short. A cell too wide still wraps onto a second line.
      const textSize = part.small === true ? SMALL : BODY;
      const lineGap = textSize + 3;
      const cellRows = [...part.rows, ...(part.subtotals ?? []), ...(part.totals ?? [])].filter(
        (each): each is readonly string[] => !isHeading(each),
      );
      const natural = part.columns.map((column, index) =>
        column.box === true
          ? usable * 0.3
          : Math.max(
              ...[column.label, ...cellRows.map((cells) => cells[index] ?? '')].map((cell) =>
                bold.widthOfTextAtSize(cell, textSize),
              ),
            ) + 12,
      );
      // Words after another column start a little in, so they never touch a figure.
      const indents = part.columns.map((column, index) =>
        index > 0 && column.right !== true && column.box !== true ? GAP : 0,
      );
      indents.forEach((indent, index) => (natural[index]! += indent));
      const rest = natural.slice(1).reduce((a, b) => a + b, 0);
      // The first column (the item, the student) keeps at least 30% of the width.
      const squeeze = rest > usable * 0.7 ? (usable * 0.7) / rest : 1;
      const widths = natural.map((width, index) => (index === 0 ? 0 : width * squeeze));
      widths[0] = usable - widths.reduce((a, b) => a + b, 0);
      const xs = widths.map(
        (_, index) => MARGIN + widths.slice(0, index).reduce((a, b) => a + b, 0),
      );
      const cellLines = (text: string, font: PDFFont, width: number): string[] =>
        wrap(text, font, textSize, width).flatMap((line) => {
          // One word wider than the column (a long code) breaks between letters.
          const pieces: string[] = [];
          let piece = '';
          for (const letter of line) {
            if (piece !== '' && font.widthOfTextAtSize(piece + letter, textSize) > width) {
              pieces.push(piece);
              piece = '';
            }
            piece += letter;
          }
          return [...pieces, piece];
        });
      const box = part.columns.some((column) => column.box === true);
      const row = (cells: readonly string[], font: PDFFont, heading = false) => {
        const lines = cells.map((cell, index) =>
          cellLines(cell, font, (widths[index] ?? 0) - 6 - indents[index]!),
        );
        const depth = Math.max(1, ...lines.map((each) => each.length));
        // A row with a box to write in is tall enough for a pen, as on the printout.
        y -= box && !heading ? 26 : textSize + 7;
        const top = y;
        lines.forEach((cellText, index) => {
          const column = part.columns[index];
          const x = xs[index] ?? 0;
          const width = widths[index] ?? 0;
          if (column?.box === true && !heading) {
            page.drawRectangle({
              x,
              y: top - 1,
              width: width - 6,
              height: 21,
              borderColor: GREY,
              borderWidth: 0.5,
            });
          }
          cellText.forEach((text, at) => {
            y = top - at * lineGap;
            if (column?.right === true) drawRight(text, x + width - 3, font, textSize);
            else draw(text, x + indents[index]!, font, textSize);
          });
        });
        y = top - (depth - 1) * lineGap - 4;
        rule();
      };
      const header = () =>
        row(
          part.columns.map((column) => column.label),
          bold,
          true,
        );

      if (part.rows.length === 0 && (part.totals?.length ?? 0) === 0) {
        room(20);
        y -= 18;
        draw(part.empty ?? 'Nothing to show.', MARGIN, regular);
        return;
      }
      if (part.caption !== undefined) {
        room(40);
        y -= 20;
        draw(part.caption, MARGIN, bold, 12);
      }
      room(40);
      header();
      for (const each of part.rows) {
        if (room(22)) header();
        if (isHeading(each)) {
          y -= 20;
          draw(each.heading, MARGIN, bold);
          y -= 2;
        } else {
          row(each, regular);
        }
      }
      for (const each of part.subtotals ?? []) {
        if (room(22)) header();
        row(each, bold);
      }
      for (const each of part.totals ?? []) {
        if (room(24)) header();
        y -= 2;
        rule(1.2, BLACK);
        row(each, bold);
      }
      y -= 8;
    };
    paper.parts.forEach(drawPart);

    room(24);
    y -= 22;
    draw(paper.printed, MARGIN, regular, SMALL, GREY);

    if (paper.voided != null) {
      // Rules §8: a reprint of a reversed payment's receipt says VOID across the page.
      texts.push('VOID');
      const voidSize = 120;
      const width = bold.widthOfTextAtSize('VOID', voidSize);
      pages[0]!.drawText('VOID', {
        x: (size.width - width * Math.cos(Math.PI / 6)) / 2,
        y: size.height / 2 - 80,
        size: voidSize,
        font: bold,
        color: GREY,
        opacity: 0.5,
        rotate: degrees(30),
      });
    }
    pages.forEach((each, index) => {
      const label = `Page ${index + 1} of ${pages.length}`;
      each.drawText(label, {
        x: right - regular.widthOfTextAtSize(label, 8),
        y: MARGIN / 2,
        size: 8,
        font: regular,
        color: GREY,
      });
    });
  }
  const saved = await doc.save();
  return { blob: new Blob([saved.slice().buffer], { type: 'application/pdf' }), texts };
}

/** Saves the file through the browser's download. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
