import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { PayslipRecord } from './payroll.model.js';

export interface PayslipPdfProfile {
  companyName: string;
  address: string;
  employeeName: string;
  employeeId: string;
  designation: string;
  department: string;
  joiningDate: string;
  bankName: string;
  accountNumber: string;
  ifsc: string;
  signerName: string;
  signerRole: string;
}

const green = rgb(0.106, 0.263, 0.196);
const ink = rgb(0.12, 0.15, 0.14);
const muted = rgb(0.35, 0.4, 0.38);
const line = rgb(0.82, 0.85, 0.83);
const paper = rgb(0.96, 0.97, 0.96);
const white = rgb(1, 1, 1);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export async function buildPayslipPdf(payslip: PayslipRecord, profile: PayslipPdfProfile) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const period = `${MONTHS[payslip.month - 1] || payslip.month} ${payslip.year}`;
  const basic = payslip.earnedBasic;
  const hra = payslip.earnedHra;
  const allowances = payslip.earnedAllowances;
  const bonus = payslip.earnedBonus;
  const overtime = payslip.overtimePay;
  const otherEarnings = 0;
  const gross = round(basic + hra + allowances + bonus + overtime + otherEarnings);
  const pf = 0;
  const professionalTax = 0;
  const tds = 0;
  const otherDeductions = payslip.appliedDeductions;
  const totalDeductions = round(pf + professionalTax + tds + otherDeductions);
  const net = payslip.netPay;

  page.drawRectangle({ x: 0, y: 760, width: 595, height: 82, color: green });
  page.drawRectangle({ x: 28, y: 778, width: 36, height: 36, color: white });
  const mark = safe(profile.companyName).slice(0, 1).toUpperCase() || 'H';
  page.drawText(mark, { x: 40, y: 790, size: 16, font: bold, color: green });
  page.drawText(fit(safe(profile.companyName), bold, 16, 470), { x: 76, y: 804, size: 16, font: bold, color: white });
  page.drawText(fit(safe(profile.address), font, 9, 470), { x: 76, y: 786, size: 9, font, color: rgb(0.86, 0.92, 0.88) });

  page.drawText('SALARY SLIP', { x: 28, y: 728, size: 16, font: bold, color: green });
  page.drawText(`Pay period: ${period}`, { x: 360, y: 730, size: 11, font: bold, color: ink });
  page.drawText(`Status: ${payslip.status}`, { x: 360, y: 714, size: 9, font, color: muted });

  let y = 690;
  const facts: Array<[string, string]> = [
    ['Employee name', profile.employeeName],
    ['Employee ID', profile.employeeId],
    ['Designation', profile.designation],
    ['Department', profile.department],
    ['Joining date', profile.joiningDate],
    ['Payable days', `${payslip.payableDays} / ${payslip.workingDays}`],
    ['Bank', profile.bankName],
    ['Account / IFSC', accountLine(profile.accountNumber, profile.ifsc)],
  ];
  y = drawFacts(page, facts, y, font, bold);
  y -= 16;
  const left = 28;
  const right = 307;
  const width = 260;
  drawTable(page, left, y, width, 'Earnings', [
    ['Basic salary', basic],
    ['HRA', hra],
    ['Allowances', allowances],
    ['Bonus / incentive', bonus],
    ['Overtime', overtime],
    ['Other earnings', otherEarnings],
  ], ['Gross salary', gross], font, bold);
  drawTable(page, right, y, width, 'Deductions', [
    ['PF', pf],
    ['Professional tax', professionalTax],
    ['TDS', tds],
    ['Other deductions', otherDeductions],
  ], ['Total deductions', totalDeductions], font, bold);

  y -= 214;
  page.drawRectangle({ x: 28, y: y - 8, width: 539, height: 46, color: paper, borderColor: line, borderWidth: 1 });
  page.drawText('Net salary', { x: 40, y: y + 18, size: 10, font, color: muted });
  page.drawText(money(net), { x: 400, y: y + 14, size: 16, font: bold, color: green });
  page.drawText(fit(rupeesInWords(net), font, 9, 500), { x: 40, y: y + 2, size: 9, font, color: ink });

  y -= 70;
  page.drawText('Employer / HR authorized signature', { x: 28, y, size: 9, font: bold, color: ink });
  page.drawText('Employee signature', { x: 360, y, size: 9, font: bold, color: ink });
  page.drawLine({ start: { x: 28, y: y - 36 }, end: { x: 220, y: y - 36 }, thickness: 0.6, color: line });
  page.drawLine({ start: { x: 360, y: y - 36 }, end: { x: 552, y: y - 36 }, thickness: 0.6, color: line });
  page.drawText(fit(`${safe(profile.signerName)} (${safe(profile.signerRole)})`, font, 8, 190), { x: 28, y: y - 50, size: 8, font, color: muted });
  page.drawText(fit(safe(profile.employeeName), font, 8, 180), { x: 360, y: y - 50, size: 8, font, color: muted });
  page.drawText('This salary slip is generated from the payroll record for the pay period shown above.', { x: 28, y: 36, size: 8, font, color: muted });

  return doc.save();
}

function drawFacts(page: PDFPage, facts: Array<[string, string]>, top: number, font: PDFFont, bold: PDFFont) {
  const rowH = 22;
  const rows = Math.ceil(facts.length / 2);
  page.drawRectangle({ x: 28, y: top - rows * rowH, width: 539, height: rows * rowH, borderColor: line, borderWidth: 1, color: white });
  facts.forEach(([label, value], index) => {
    const col = index % 2;
    const row = Math.floor(index / 2);
    const x = 36 + col * 270;
    const y = top - 15 - row * rowH;
    page.drawText(label, { x, y, size: 8, font, color: muted });
    page.drawText(fit(safe(value), bold, 9, 145), { x: x + 92, y, size: 9, font: bold, color: ink });
  });
  return top - rows * rowH;
}

function drawTable(page: PDFPage, x: number, top: number, width: number, title: string, rows: Array<[string, number]>, total: [string, number], font: PDFFont, bold: PDFFont) {
  const head = 22;
  const rowH = 20;
  const height = head + rows.length * rowH + 24;
  page.drawRectangle({ x, y: top - height, width, height, borderColor: line, borderWidth: 1 });
  page.drawRectangle({ x, y: top - head, width, height: head, color: green });
  page.drawText(title, { x: x + 8, y: top - 15, size: 10, font: bold, color: white });
  page.drawText('Amount (Rs)', { x: x + width - 72, y: top - 15, size: 8, font, color: white });
  rows.forEach(([label, amount], index) => {
    const y = top - head - 14 - index * rowH;
    page.drawText(label, { x: x + 8, y, size: 9, font, color: ink });
    const text = money(amount);
    page.drawText(text, { x: x + width - 8 - font.widthOfTextAtSize(text, 9), y, size: 9, font, color: ink });
  });
  const totalY = top - height + 8;
  page.drawRectangle({ x, y: top - height, width, height: 24, color: paper });
  page.drawText(total[0], { x: x + 8, y: totalY, size: 9, font: bold, color: ink });
  const totalText = money(total[1]);
  page.drawText(totalText, { x: x + width - 8 - bold.widthOfTextAtSize(totalText, 9), y: totalY, size: 9, font: bold, color: ink });
}

function accountLine(account: string, ifsc: string) {
  if (!account || account === 'Not added') return 'Not added';
  return ifsc && ifsc !== 'Not added' ? `${account} / ${ifsc}` : account;
}

function money(value: number) {
  return `Rs ${round(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function round(value: number) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function safe(value: string) {
  return String(value || '').replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim() || '-';
}

function fit(value: string, font: PDFFont, size: number, max: number) {
  let text = safe(value);
  while (text.length > 1 && font.widthOfTextAtSize(text, size) > max) text = text.slice(0, -2);
  return text;
}

function rupeesInWords(amount: number) {
  const rupees = Math.floor(Math.abs(round(amount)));
  const paise = Math.round((Math.abs(round(amount)) - rupees) * 100);
  const body = rupees === 0 ? 'Zero' : indianWords(rupees);
  const extra = paise ? ` and ${indianWords(paise)} Paise` : '';
  return `Rupees ${body}${extra} Only`;
}

function indianWords(value: number) {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const chunk = (n: number): string => {
    if (n < 20) return ones[n];
    if (n < 100) return `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ''}`.trim();
    return `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${chunk(n % 100)}` : ''}`.trim();
  };
  const parts = [
    [10000000, 'Crore'],
    [100000, 'Lakh'],
    [1000, 'Thousand'],
  ] as const;
  let rest = value;
  const words: string[] = [];
  for (const [unit, label] of parts) {
    const count = Math.floor(rest / unit);
    if (count) words.push(`${chunk(count)} ${label}`);
    rest %= unit;
  }
  if (rest) words.push(chunk(rest));
  return words.join(' ');
}
