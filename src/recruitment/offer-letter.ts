import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { EmploymentType } from './recruitment.model.js';

export interface OfferLetterPdfInput {
  companyName: string;
  candidateName: string;
  email: string;
  phone: string;
  designation: string;
  joiningDate: string;
  location: string | null;
  employmentType: EmploymentType;
  reportingTo: string | null;
  basicSalary: number;
  hra: number;
  allowances: number;
  bonus: number;
  deductions: number;
  monthlySalary: number;
  netSalary: number;
  issuedOn: string;
  issuedByName: string;
  issuedByRole: string;
}

export async function buildOfferPdf(input: OfferLetterPdfInput) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.12, 0.16, 0.15);
  const green = rgb(0.11, 0.26, 0.2);
  const muted = rgb(0.32, 0.38, 0.36);
  let y = 790;

  page.drawRectangle({ x: 0, y: 800, width: 595, height: 42, color: green });
  page.drawText(input.companyName, { x: 48, y: 816, size: 16, font: bold, color: rgb(1, 1, 1) });
  y = 760;
  y = drawLine(page, 'OFFER LETTER', 48, y, bold, 18, green);
  y = drawLine(page, `Date: ${input.issuedOn}`, 48, y - 6, font, 11, muted);
  y -= 22;
  y = drawWrapped(page, `Dear ${input.candidateName},`, 48, y, bold, 12, ink, 500);
  y -= 8;
  y = drawWrapped(
    page,
    `We are pleased to offer you the position of ${input.designation} at ${input.companyName}. This letter sets out the role and the monthly salary for your appointment.`,
    48,
    y,
    font,
    11,
    ink,
    500,
  );
  y -= 16;
  y = drawLine(page, 'Appointment', 48, y, bold, 13, green);
  y -= 8;
  const details = [
    ['Candidate', input.candidateName],
    ['Email', input.email],
    ['Phone', input.phone],
    ['Designation', input.designation],
    ['Employment type', input.employmentType],
    ['Joining date', input.joiningDate],
    ['Location', input.location || 'As assigned'],
    ['Reporting to', input.reportingTo || 'As assigned'],
  ];
  for (const [label, value] of details) {
    page.drawText(label, { x: 48, y, size: 11, font, color: muted });
    page.drawText(value, { x: 190, y, size: 11, font: bold, color: ink });
    y -= 18;
  }
  y -= 8;
  y = drawLine(page, 'Monthly salary', 48, y, bold, 13, green);
  y -= 10;
  const salary: Array<[string, number]> = [
    ['Basic salary', input.basicSalary],
    ['HRA', input.hra],
    ['Allowances', input.allowances],
    ['Bonus', input.bonus],
    ['Gross salary', input.monthlySalary],
    ['Deductions', input.deductions],
    ['Net salary', input.netSalary],
  ];
  for (const [label, amount] of salary) {
    const strong = label === 'Gross salary' || label === 'Net salary';
    page.drawText(label, { x: 48, y, size: 11, font: strong ? bold : font, color: ink });
    page.drawText(rupee(amount), { x: 360, y, size: 11, font: bold, color: strong ? green : ink });
    y -= 18;
  }
  y -= 10;
  y = drawWrapped(
    page,
    'This offer is confidential. Please confirm your acceptance with HR. The appointment starts on the joining date above, subject to the documents you submit.',
    48,
    y,
    font,
    11,
    ink,
    500,
  );
  y -= 28;
  y = drawLine(page, input.issuedByName, 48, y, bold, 12, ink);
  y = drawLine(page, input.issuedByRole, 48, y, font, 11, muted);
  y = drawLine(page, input.companyName, 48, y, font, 11, muted);
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

function drawLine(page: PDFPage, text: string, x: number, y: number, font: PDFFont, size: number, color: ReturnType<typeof rgb>) {
  page.drawText(text, { x, y, size, font, color });
  return y - size - 6;
}

function drawWrapped(page: PDFPage, text: string, x: number, y: number, font: PDFFont, size: number, color: ReturnType<typeof rgb>, width: number) {
  for (const line of wrap(text, font, size, width)) {
    page.drawText(line, { x, y, size, font, color });
    y -= size + 5;
  }
  return y;
}

function wrap(text: string, font: PDFFont, size: number, width: number) {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > width && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function rupee(amount: number) {
  return `Rs. ${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
