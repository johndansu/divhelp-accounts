import fontkit from '@pdf-lib/fontkit';
import { formatBalance, formatNaira, kobo } from '@divhelp/shared';
import { degrees, grayscale, PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';
import { contactLine, type ReceiptData } from '../local/receipts.js';
import { formatDay, formatMoment } from '../ui/dates.js';
import regularUrl from './fonts/IBMPlexSans-Regular.woff2?url';
import semiBoldUrl from './fonts/IBMPlexSans-SemiBold.woff2?url';

// The receipt as a PDF file, made on this PC so it works offline (docs/05 §8: A4, black and
// one grey, IBM Plex Sans 11 pt). The full font files carry the naira sign. Loaded only when
// someone asks for a PDF, so pdf-lib stays out of the first page load.

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 56;
const BODY = 11;
/** The crest's largest side in points: 25 mm, as on the printed sheets. */
const CREST = 71;
const BLACK = grayscale(0);
const GREY = grayscale(0.4);

interface Fonts {
  readonly regular: PDFFont;
  readonly bold: PDFFont;
}

async function bytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('A file for the receipt could not be loaded.');
  return response.arrayBuffer();
}

function rightAligned(page: PDFPage, text: string, y: number, font: PDFFont, size: number) {
  const width = font.widthOfTextAtSize(text, size);
  page.drawText(text, { x: A4.width - MARGIN - width, y, size, font, color: BLACK });
}

export async function receiptPdf(receipt: ReceiptData): Promise<Blob> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const [regular, bold] = await Promise.all([bytes(regularUrl), bytes(semiBoldUrl)]);
  const fonts: Fonts = { regular: await doc.embedFont(regular), bold: await doc.embedFont(bold) };
  doc.setTitle(`Receipt ${receipt.receiptNo}`);
  doc.setAuthor(receipt.school.name);
  doc.setCreator('Divhelp Accounts');

  const page = doc.addPage([A4.width, A4.height]);
  const top = A4.height - MARGIN;
  const school = receipt.school;

  // The school's crest at the left of the letterhead, as on the printed receipt.
  let textX = MARGIN;
  let crestBottom = top;
  if (school.logoUrl !== null) {
    const crest = await doc.embedPng(await bytes(school.logoUrl));
    const size = crest.scaleToFit(CREST, CREST);
    crestBottom = top - size.height;
    page.drawImage(crest, { x: MARGIN, y: crestBottom, width: size.width, height: size.height });
    textX = MARGIN + size.width + 14;
  }
  let y = top - 16;
  page.drawText(school.name, { x: textX, y, size: 16, font: fonts.bold, color: BLACK });
  for (const line of [school.motto, ...school.addresses, contactLine(school)].filter(Boolean)) {
    y -= 15;
    page.drawText(line, { x: textX, y, size: 10, font: fonts.regular, color: GREY });
  }
  y = Math.min(y, crestBottom) - 18;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: A4.width - MARGIN, y },
    thickness: 1,
    color: GREY,
  });

  y -= 30;
  page.drawText('Receipt', { x: MARGIN, y, size: 14, font: fonts.bold, color: BLACK });
  rightAligned(page, receipt.receiptNo, y, fonts.bold, 14);

  const rows: [string, string][] = [
    ['Date paid', formatDay(receipt.postedOn)],
    ['Student', receipt.student],
    ['Admission number', receipt.admissionNo],
    ['Class', receipt.className],
    ['Term', receipt.term],
    ['Method', receipt.method],
    ['Paid into', receipt.account],
    ['Reference', receipt.reference],
  ];
  y -= 16;
  for (const [label, value] of rows.filter(([, value]) => value !== '')) {
    y -= 22;
    page.drawText(label, { x: MARGIN, y, size: BODY, font: fonts.regular, color: GREY });
    page.drawText(value, { x: MARGIN + 150, y, size: BODY, font: fonts.regular, color: BLACK });
  }

  y -= 40;
  page.drawText('Amount paid', { x: MARGIN, y, size: 12, font: fonts.bold, color: BLACK });
  rightAligned(page, formatNaira(kobo(receipt.amountKobo)), y, fonts.bold, 20);
  y -= 26;
  page.drawText('Balance after this payment', {
    x: MARGIN,
    y,
    size: BODY,
    font: fonts.regular,
    color: GREY,
  });
  rightAligned(page, formatBalance(kobo(receipt.balanceAfterKobo)), y, fonts.regular, BODY);

  y -= 48;
  const recorded = `Recorded by ${receipt.recordedBy || 'the accounts office'} on ${formatMoment(receipt.recordedAt)}`;
  page.drawText(recorded, { x: MARGIN, y, size: 10, font: fonts.regular, color: GREY });

  if (receipt.void) {
    // Rules §8: a reprint of a reversed payment's receipt says VOID across the page.
    const size = 120;
    const width = fonts.bold.widthOfTextAtSize('VOID', size);
    page.drawText('VOID', {
      x: (A4.width - width * Math.cos(Math.PI / 6)) / 2,
      y: A4.height / 2 - 80,
      size,
      font: fonts.bold,
      color: GREY,
      opacity: 0.5,
      rotate: degrees(30),
    });
  }

  const saved = await doc.save();
  return new Blob([saved.slice().buffer], { type: 'application/pdf' });
}
