import { Injectable } from '@nestjs/common';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { PayrollRecord } from './payroll.model.js';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function money(val: number) {
  return `INR ${Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(iso?: string | null) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return 'Pending';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${String(d).padStart(2, '0')} ${SHORT_MONTHS[(m || 1) - 1] || ''} ${y}`;
}

function amountToWords(num: number): string {
  const whole = Math.floor(Math.max(0, Number(num) || 0));
  if (whole === 0) return 'Rupees Zero Only';
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const twoDigits = (n: number) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ' ' + ones[n % 10] : ''}`);
  const threeDigits = (n: number) => {
    const h = Math.floor(n / 100);
    const rem = n % 100;
    return `${h ? ones[h] + ' Hundred' : ''}${h && rem ? ' ' : ''}${rem ? twoDigits(rem) : ''}`;
  };
  const crore = Math.floor(whole / 10000000);
  const lakh = Math.floor((whole % 10000000) / 100000);
  const thousand = Math.floor((whole % 100000) / 1000);
  const rest = whole % 1000;
  const parts: string[] = [];
  if (crore) parts.push(`${twoDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (rest) parts.push(threeDigits(rest));
  return `Rupees ${parts.join(' ')} Only`;
}

export interface PayslipBankMeta {
  bankName?: string | null;
  accountNumber?: string | null;
  ifsc?: string | null;
}

@Injectable()
export class PayrollPdfService {
  async generatePayslipPdf(record: PayrollRecord, bank?: PayslipBankMeta | null): Promise<Buffer> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);

    // HRMS Green Theme Palette
    const greenDark = rgb(0.024, 0.365, 0.208); // #065D35
    const greenPrimary = rgb(0.031, 0.486, 0.208); // #087C35
    const mintBg = rgb(0.949, 0.973, 0.961); // #F2F8F5
    const mintHeader = rgb(0.91, 0.961, 0.925); // #E8F5EC
    const mintBorder = rgb(0.839, 0.925, 0.878); // #D6ECE0
    const roseHeader = rgb(0.996, 0.949, 0.949); // #FEF2F2
    const roseText = rgb(0.65, 0.11, 0.11);
    const textDark = rgb(0.094, 0.157, 0.125); // #182820
    const textMuted = rgb(0.408, 0.463, 0.435); // #68766F
    const borderLight = rgb(0.882, 0.91, 0.894); // #E1E8E4
    const white = rgb(1, 1, 1);

    const margin = 28;
    const pageW = 595;
    const contentW = pageW - margin * 2;

    // Outer Card Frame
    page.drawRectangle({
      x: margin,
      y: 36,
      width: contentW,
      height: 774,
      color: white,
      borderColor: borderLight,
      borderWidth: 1,
    });

    // Top Header Banner (Left: Company Branding, Right: Green Salary Slip Banner)
    const headerH = 74;
    const headerY = 810 - headerH;
    page.drawRectangle({
      x: margin,
      y: headerY,
      width: contentW,
      height: headerH,
      color: white,
    });
    // Right green accent banner
    page.drawRectangle({
      x: margin + 275,
      y: headerY,
      width: contentW - 275,
      height: headerH,
      color: greenDark,
    });
    // Decorative lighter green diagonal/overlay strip
    page.drawRectangle({
      x: margin + 260,
      y: headerY,
      width: 24,
      height: headerH,
      color: greenPrimary,
    });

    // Company monogram box
    const companyName = record.companyName || 'HRMS Organization';
    page.drawRectangle({
      x: margin + 16,
      y: headerY + 19,
      width: 36,
      height: 36,
      color: greenDark,
    });
    page.drawText((companyName[0] || 'H').toUpperCase(), {
      x: margin + 28,
      y: headerY + 30,
      size: 18,
      font: bold,
      color: white,
    });

    page.drawText(companyName.slice(0, 28), {
      x: margin + 62,
      y: headerY + 41,
      size: 14,
      font: bold,
      color: textDark,
    });
    page.drawText('Human Resource & Payroll Division', {
      x: margin + 62,
      y: headerY + 25,
      size: 9,
      font,
      color: textMuted,
    });

    // Right Banner Text
    page.drawText('Salary Slip', {
      x: margin + 395,
      y: headerY + 42,
      size: 18,
      font: bold,
      color: white,
    });
    const periodLabel =
      record.periodStart && record.periodEnd
        ? `Pay Period: ${fmtDate(record.periodStart)} - ${fmtDate(record.periodEnd)}`
        : `Pay Period: ${MONTH_NAMES[(record.month || 1) - 1] || record.month} ${record.year}`;
    page.drawText(periodLabel, {
      x: margin + 320,
      y: headerY + 23,
      size: 9,
      font,
      color: rgb(0.86, 0.96, 0.9),
    });

    // Employee & Attendance Info Card
    const infoH = 98;
    const infoY = headerY - infoH - 14;
    page.drawRectangle({
      x: margin + 14,
      y: infoY,
      width: contentW - 28,
      height: infoH,
      color: mintBg,
      borderColor: mintBorder,
      borderWidth: 1,
    });

    // Employee Name & Role on Left
    const empCode = `EMP-${record.userId.slice(0, 6).toUpperCase()}`;
    page.drawText((record.userName || 'Employee').slice(0, 24), {
      x: margin + 28,
      y: infoY + 66,
      size: 13,
      font: bold,
      color: textDark,
    });
    page.drawText((record.designation || 'Staff').slice(0, 26), {
      x: margin + 28,
      y: infoY + 49,
      size: 9,
      font,
      color: textMuted,
    });
    page.drawText(empCode, {
      x: margin + 28,
      y: infoY + 34,
      size: 8.5,
      font: bold,
      color: greenDark,
    });
    page.drawText(`Status: ${record.status || 'Generated'}`, {
      x: margin + 28,
      y: infoY + 16,
      size: 8.5,
      font: bold,
      color: greenPrimary,
    });

    // Divider line
    page.drawLine({
      start: { x: margin + 178, y: infoY + 12 },
      end: { x: margin + 178, y: infoY + infoH - 12 },
      thickness: 0.8,
      color: mintBorder,
    });

    const infoGrid: Array<[number, number, string, string]> = [
      [margin + 190, infoY + 70, 'Department', (record.departmentName || 'General').slice(0, 14)],
      [margin + 190, infoY + 48, 'Pay Date', fmtDate(record.paidAt)],
      [margin + 190, infoY + 26, 'Working Days', String(record.workingDays ?? record.workingDaysPerMonth ?? 30)],
      [margin + 355, infoY + 70, 'Present Days', `${record.presentDays ?? 0} days`],
      [margin + 355, infoY + 48, 'Leave (PL/UL)', `${record.paidLeaveDays ?? 0}d / ${record.unpaidLeaveDays ?? 0}d`],
      [margin + 355, infoY + 26, 'Work / OT Hrs', `${record.actualWorkingHours ?? 0}h / ${record.overtimeHours ?? 0}h`],
    ];
    for (const [gx, gy, label, val] of infoGrid) {
      page.drawText(`${label}:`, { x: gx, y: gy, size: 8.5, font, color: textMuted });
      page.drawText(val, { x: gx + 70, y: gy, size: 8.5, font: bold, color: textDark });
    }

    // Side-by-Side Earnings & Deductions Cards
    const colGap = 14;
    const colW = (contentW - 28 - colGap) / 2;
    const leftBoxX = margin + 14;
    const rightBoxX = leftBoxX + colW + colGap;

    const earnings: Array<[string, number]> = [
      ['Earned Basic Salary', record.earnedBasicSalary],
      ['House Rent Allowance (HRA)', record.hra],
      ['Dearness Allowance (DA)', record.da],
      ['Other / Special Allowance', record.otherAllowances],
      ['Travel Allowance', record.travelAllowance],
      ['Medical Allowance', record.medicalAllowance],
      ['Bonus & Incentives', Number(record.bonus || 0) + Number(record.incentives || 0)],
      ['Overtime Pay', record.overtimePay],
      ['Other Earnings', record.otherEarnings],
    ].filter(([, amt], idx) => idx < 2 || Number(amt || 0) > 0) as Array<[string, number]>;

    const deductions: Array<[string, number]> = [
      [`PF (Employee - ${record.employeePfRate ?? 12}%)`, record.employeePfAmount],
      ['Professional Tax', record.professionalTax],
      ['TDS / Income Tax', record.tds],
      ['Advance Salary Recovery', record.advanceSalaryDeduction],
      ['Loan Deduction', record.loanDeduction],
      ['Other Deductions', record.otherDeductions],
    ].filter(([, amt], idx) => idx < 2 || Number(amt || 0) > 0) as Array<[string, number]>;

    const maxRows = Math.max(earnings.length, deductions.length, 5);
    const rowH = 22;
    const tableHeaderH = 54;
    const tableFooterH = 30;
    const boxH = tableHeaderH + maxRows * rowH + tableFooterH;
    const boxY = infoY - boxH - 16;

    const drawSideBox = (
      bx: number,
      title: string,
      headerColor: ReturnType<typeof rgb>,
      titleColor: ReturnType<typeof rgb>,
      rows: Array<[string, number]>,
      totalLabel: string,
      totalValue: number,
    ) => {
      page.drawRectangle({
        x: bx,
        y: boxY,
        width: colW,
        height: boxH,
        color: white,
        borderColor: borderLight,
        borderWidth: 1,
      });
      // Card Header
      page.drawRectangle({
        x: bx,
        y: boxY + boxH - 28,
        width: colW,
        height: 28,
        color: headerColor,
      });
      page.drawText(title, { x: bx + 12, y: boxY + boxH - 18, size: 10.5, font: bold, color: titleColor });

      // Column Subheader
      page.drawText('Particulars', { x: bx + 12, y: boxY + boxH - 45, size: 8.5, font: bold, color: textDark });
      page.drawText('Amount', { x: bx + colW - 62, y: boxY + boxH - 45, size: 8.5, font: bold, color: textDark });
      page.drawLine({
        start: { x: bx + 10, y: boxY + boxH - 52 },
        end: { x: bx + colW - 10, y: boxY + boxH - 52 },
        thickness: 0.7,
        color: borderLight,
      });

      // Rows
      rows.forEach(([label, val], idx) => {
        const ry = boxY + boxH - tableHeaderH - idx * rowH - 14;
        page.drawText(label, { x: bx + 12, y: ry, size: 8.5, font, color: textDark });
        page.drawText(money(val), { x: bx + colW - 86, y: ry, size: 8.5, font: bold, color: textDark });
        if (idx < rows.length - 1) {
          page.drawLine({
            start: { x: bx + 10, y: ry - 7 },
            end: { x: bx + colW - 10, y: ry - 7 },
            thickness: 0.4,
            color: borderLight,
          });
        }
      });

      // Footer Total Bar
      page.drawRectangle({
        x: bx,
        y: boxY,
        width: colW,
        height: tableFooterH,
        color: headerColor,
      });
      page.drawText(totalLabel, { x: bx + 12, y: boxY + 11, size: 9.5, font: bold, color: titleColor });
      page.drawText(money(totalValue), { x: bx + colW - 92, y: boxY + 11, size: 10, font: bold, color: titleColor });
    };

    drawSideBox(leftBoxX, 'Earnings', mintHeader, greenDark, earnings, 'Total Earnings', record.grossSalary);
    drawSideBox(rightBoxX, 'Deductions', roseHeader, roseText, deductions, 'Total Deductions', record.totalDeductions);

    // Net Payable Banner
    const netH = 58;
    const netY = boxY - netH - 16;
    page.drawRectangle({
      x: margin + 14,
      y: netY,
      width: contentW - 28,
      height: netH,
      color: mintBg,
      borderColor: mintBorder,
      borderWidth: 1,
    });
    page.drawText('Net Payable (In Words)', {
      x: margin + 28,
      y: netY + 37,
      size: 9.5,
      font: bold,
      color: textDark,
    });
    page.drawText(amountToWords(record.netSalary).slice(0, 56), {
      x: margin + 28,
      y: netY + 19,
      size: 8.5,
      font,
      color: textMuted,
    });

    // Net Pay Green Pill
    page.drawRectangle({
      x: margin + contentW - 220,
      y: netY + 11,
      width: 192,
      height: 36,
      color: greenDark,
    });
    page.drawText('Net Pay:', {
      x: margin + contentW - 208,
      y: netY + 24,
      size: 9.5,
      font,
      color: rgb(0.85, 0.96, 0.89),
    });
    page.drawText(money(record.netSalary), {
      x: margin + contentW - 150,
      y: netY + 23,
      size: 12,
      font: bold,
      color: white,
    });

    // Employer PF Info Note
    const noteY = netY - 18;
    page.drawText(
      `Employer PF Contribution (${record.employerPfRate ?? 12}% - separate, not deducted from Net Pay): ${money(record.employerPfAmount)}`,
      { x: margin + 16, y: noteY, size: 8, font, color: textMuted },
    );

    if (record.isHeld && record.holdReason) {
      page.drawText(`Salary Hold Reason: ${record.holdReason}`, {
        x: margin + 16,
        y: noteY - 14,
        size: 8.5,
        font: bold,
        color: roseText,
      });
    }

    // Bottom Bank & Authorized Signatory Footer
    const footY = 58;
    page.drawLine({
      start: { x: margin + 14, y: footY + 42 },
      end: { x: margin + contentW - 14, y: footY + 42 },
      thickness: 0.8,
      color: borderLight,
    });

    const maskedAcct = bank?.accountNumber
      ? `XXXX${String(bank.accountNumber).slice(-4)}`
      : 'Not Added';

    const footCols: Array<[number, string, string]> = [
      [margin + 18, 'Payment Mode', record.paymentMethod || 'Bank Transfer'],
      [margin + 128, 'Bank Name', (bank?.bankName || 'Not Added').slice(0, 16)],
      [margin + 238, 'Account No.', maskedAcct],
      [margin + 338, 'IFSC Code', (bank?.ifsc || 'Not Added').slice(0, 14)],
    ];
    for (const [fx, flabel, fval] of footCols) {
      page.drawText(flabel, { x: fx, y: footY + 22, size: 8, font: bold, color: textDark });
      page.drawText(fval, { x: fx, y: footY + 8, size: 8, font, color: textMuted });
    }

    page.drawLine({
      start: { x: margin + contentW - 115, y: footY + 20 },
      end: { x: margin + contentW - 18, y: footY + 20 },
      thickness: 0.7,
      color: textMuted,
    });
    page.drawText('Authorized Signatory', {
      x: margin + contentW - 110,
      y: footY + 8,
      size: 8,
      font: bold,
      color: textDark,
    });

    const bytes = await doc.save();
    return Buffer.from(bytes);
  }
}
