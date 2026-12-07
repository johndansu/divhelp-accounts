import fontkit from '@pdf-lib/fontkit';
import { formatNaira, kobo } from '@divhelp/shared';
import { grayscale, PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';
import { monthName, type RunSlip } from '../local/payroll.js';
import { contactLine, type School } from '../local/receipts.js';
import { formatDay, todayIso } from '../ui/dates.js';
import regularUrl from './fonts/IBMPlexSans-Regular.woff2?url';
import semiBoldUrl from './fonts/IBMPlexSans-SemiBold.woff2?url';

// Payslips as one PDF file, one a page, made on this PC so it works offline (John, 6 Dec
// 2026: "Save all as PDF", and one person's on its own). Same look as the receipt PDF:
// A4, black and one grey, IBM Plex Sans 11 pt. Loaded only when someone asks for it.

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 56;
const BODY = 11;
const BLACK = grayscale(0);
const GREY = grayscale(0.4);

interface Fonts {
  readonly regular: PDFFont;
  readonly bold: PDFFont;
}

const money = (amount: bigint | null) => formatNaira(kobo(amount ?? 0n));

async function bytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('The payslip font could not be loaded.');
  return response.arrayBuffer();
}

function rightAligned(page: PDFPage, text: string, y: number, font: PDFFont, size: number) {
  const width = font.widthOfTextAtSize(text, size);
  page.drawText(text, { x: A4.width - MARGIN - width, y, size, font, color: BLACK });
}

function rule(page: PDFPage, y: number, thickness = 1) {
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: A4.width - MARGIN, y },
    thickness,
    color: GREY,
  });
}

function drawPayslip(page: PDFPage, fonts: Fonts, slip: RunSlip, month: string, school: School) {
  let y = A4.height - MARGIN - 16;
  page.drawText(school.name, { x: MARGIN, y, size: 16, font: fonts.bold, color: BLACK });
  for (const line of [...school.addresses, contactLine(school)].filter(Boolean)) {
    y -= 15;
    page.drawText(line, { x: MARGIN, y, size: 10, font: fonts.regular, color: GREY });
  }
  y -= 18;
  rule(page, y);

  y -= 30;
  page.drawText('Payslip', { x: MARGIN, y, size: 14, font: fonts.bold, color: BLACK });
  rightAligned(page, monthName(month), y, fonts.bold, 14);

  const facts: [string, string][] = [
    ['Staff', slip.fullName],
    ['Staff number', slip.staffNo],
    ['Role', slip.roleTitle],
    [
      'Days paid',
      slip.daysEmployed < slip.daysInMonth ? `${slip.daysEmployed} of ${slip.daysInMonth}` : '',
    ],
  ];
  y -= 8;
  for (const [label, value] of facts.filter(([, value]) => value !== '')) {
    y -= 20;
    page.drawText(label, { x: MARGIN, y, size: BODY, font: fonts.regular, color: GREY });
    page.drawText(value, { x: MARGIN + 150, y, size: BODY, font: fonts.regular, color: BLACK });
  }

  const section = (heading: string, lines: RunSlip['earnings'], total: string, kobo: bigint) => {
    y -= 34;
    page.drawText(heading, { x: MARGIN, y, size: 12, font: fonts.bold, color: BLACK });
    for (const line of lines) {
      y -= 20;
      page.drawText(line.name, { x: MARGIN, y, size: BODY, font: fonts.regular, color: BLACK });
      rightAligned(page, money(line.amountKobo), y, fonts.regular, BODY);
    }
    y -= 10;
    rule(page, y, 0.5);
    y -= 16;
    page.drawText(total, { x: MARGIN, y, size: BODY, font: fonts.bold, color: BLACK });
    rightAligned(page, money(kobo), y, fonts.bold, BODY);
  };
  section('Pay', slip.earnings, 'Gross pay', slip.grossKobo);
  if (slip.deductions.length > 0) {
    section('Deductions', slip.deductions, 'Total deductions', slip.totalDeductionsKobo);
  }

  y -= 40;
  page.drawText('Net pay', { x: MARGIN, y, size: 12, font: fonts.bold, color: BLACK });
  rightAligned(page, money(slip.netKobo), y, fonts.bold, 20);

  if (slip.employer.length > 0) {
    y -= 36;
    const extra = slip.employer.map((line) => `${line.name} ${money(line.amountKobo)}`).join(', ');
    page.drawText(`Paid by the school on top of this pay: ${extra}.`, {
      x: MARGIN,
      y,
      size: 10,
      font: fonts.regular,
      color: GREY,
    });
  }
  y -= 28;
  page.drawText(`Printed on ${formatDay(todayIso())}`, {
    x: MARGIN,
    y,
    size: 10,
    font: fonts.regular,
    color: GREY,
  });
}

/** One page per payslip, in the order given. */
export async function payslipsPdf(
  slips: readonly RunSlip[],
  month: string,
  school: School,
): Promise<Blob> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const [regular, bold] = await Promise.all([bytes(regularUrl), bytes(semiBoldUrl)]);
  const fonts: Fonts = { regular: await doc.embedFont(regular), bold: await doc.embedFont(bold) };
  doc.setTitle(
    slips.length === 1
      ? `Payslip ${slips[0]!.fullName} ${monthName(month)}`
      : `Payslips ${monthName(month)}`,
  );
  doc.setAuthor(school.name);
  doc.setCreator('Divhelp Accounts');
  for (const slip of slips)
    drawPayslip(doc.addPage([A4.width, A4.height]), fonts, slip, month, school);
  const saved = await doc.save();
  return new Blob([saved.slice().buffer], { type: 'application/pdf' });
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
