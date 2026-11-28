import { Injectable } from '@nestjs/common';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { PayrollRecord } from './payroll.model.js';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function money(val: number) {
  return `INR ${Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

@Injectable()
export class PayrollPdfService {
  async generatePayslipPdf(record: PayrollRecord): Promise<Buffer> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const dark = rgb(0.11, 0.26, 0.2);
    const muted = rgb(0.4, 0.45, 0.5);
    const text = rgb(0.12, 0.15, 0.18);
    const line = rgb(0.85, 0.88, 0.9);
    let y = 795;
    const left = 45;
    const right = 550;

    page.drawText(record.companyName || 'HRMS Organization', { x: left, y, size: 18, font: bold, color: dark });
    y -= 18;
    const periodLabel = `${MONTH_NAMES[(record.month || 1) - 1] || record.month} ${record.year}`;
    page.drawText(`Salary Slip — ${periodLabel}`, { x: left, y, size: 12, font: bold, color: text });
    page.drawText(`Status: ${record.status}`, { x: 420, y, size: 11, font: bold, color: dark });
    y -= 12;
    page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 1, color: line });
    y -= 20;

    const infoRows: Array<[string, string, string, string]> = [
      ['Employee Name', record.userName || 'Employee', 'Employee ID', record.userId.slice(0, 8).toUpperCase()],
      ['Department', record.departmentName || 'General', 'Designation', record.designation || 'Staff'],
      ['Working Days', String(record.workingDays ?? record.workingDaysPerMonth), 'Present Days', String(record.presentDays ?? 0)],
      ['Regular Hours', `${record.regularWorkingHours ?? record.actualWorkingHours} hrs`, 'Overtime Hours', `${record.overtimeHours} hrs`],
      ['Paid Leave', `${record.paidLeaveDays} day(s)`, 'Unpaid Leave', `${record.unpaidLeaveDays} day(s)`],
      ['Payable Hours', `${record.payableHours} hrs`, 'Payment Date', record.paidAt ? record.paidAt.slice(0, 10) : 'Pending'],
      ['Payment Method', record.paymentMethod || 'Bank Transfer', 'Payment Ref', record.paymentReference || '—'],
    ];

    for (const [k1, v1, k2, v2] of infoRows) {
      page.drawText(`${k1}:`, { x: left, y, size: 9.5, font: bold, color: muted });
      page.drawText(v1, { x: left + 95, y, size: 9.5, font, color: text });
      page.drawText(`${k2}:`, { x: 315, y, size: 9.5, font: bold, color: muted });
      page.drawText(v2, { x: 410, y, size: 9.5, font, color: text });
      y -= 16;
    }

    if (record.isHeld && record.holdReason) {
      y -= 4;
      page.drawText(`Salary Hold Reason: ${record.holdReason}`, {
        x: left,
        y,
        size: 9.5,
        font: bold,
        color: rgb(0.75, 0.2, 0.2),
      });
      y -= 16;
    }

    y -= 8;
    page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 1, color: line });
    y -= 20;
    page.drawText('EARNINGS', { x: left, y, size: 10.5, font: bold, color: dark });
    page.drawText('DEDUCTIONS', { x: 315, y, size: 10.5, font: bold, color: dark });
    y -= 16;

    const earnings: Array<[string, number]> = [
      ['Earned Basic (Hours)', record.earnedBasicSalary],
      ['HRA', record.hra],
      ['DA', record.da],
      ['Other Allowances', record.otherAllowances],
      ['Travel Allowance', record.travelAllowance],
      ['Medical Allowance', record.medicalAllowance],
      ['Bonus & Incentives', record.bonus + record.incentives],
      ['Overtime Pay', record.overtimePay],
      ['Other Earnings', record.otherEarnings],
    ];
    const deductions: Array<[string, number]> = [
      [`Employee PF (${record.employeePfRate}%)`, record.employeePfAmount],
      ['Advance Recovery', record.advanceSalaryDeduction],
      ['Loan Deduction', record.loanDeduction],
      ['Professional Tax', record.professionalTax],
      ['TDS', record.tds],
      ['Other Deductions', record.otherDeductions],
    ];

    const maxRows = Math.max(earnings.length, deductions.length);
    for (let i = 0; i < maxRows; i += 1) {
      if (earnings[i]) {
        page.drawText(earnings[i][0], { x: left, y, size: 9.5, font, color: text });
        page.drawText(money(earnings[i][1]), { x: 195, y, size: 9.5, font, color: text });
      }
      if (deductions[i]) {
        page.drawText(deductions[i][0], { x: 315, y, size: 9.5, font, color: text });
        page.drawText(money(deductions[i][1]), { x: 465, y, size: 9.5, font, color: text });
      }
      y -= 16;
    }

    y -= 8;
    page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 1, color: line });
    y -= 20;
    page.drawText('Gross Salary:', { x: left, y, size: 10.5, font: bold, color: text });
    page.drawText(money(record.grossSalary), { x: 195, y, size: 10.5, font: bold, color: text });
    page.drawText('Total Deductions:', { x: 315, y, size: 10.5, font: bold, color: text });
    page.drawText(money(record.totalDeductions), { x: 465, y, size: 10.5, font: bold, color: text });
    y -= 22;
    page.drawText('NET SALARY PAYABLE:', { x: left, y, size: 12, font: bold, color: dark });
    page.drawText(money(record.netSalary), { x: 195, y, size: 12, font: bold, color: dark });
    y -= 22;
    page.drawText(
      `Employer PF Contribution (${record.employerPfRate}% — recorded separately, not deducted from Net Pay): ${money(record.employerPfAmount)}`,
      { x: left, y, size: 9, font, color: muted },
    );

    const bytes = await doc.save();
    return Buffer.from(bytes);
  }
}
