export const BASE_MONTHLY_SALARY = 30000;

export const PAYSLIP_STATUSES = ['Generated', 'Paid'] as const;
export const PAYROLL_ROLES = ['EMPLOYEE', 'HR', 'MANAGER'] as const;

export type PayslipStatus = (typeof PAYSLIP_STATUSES)[number];

export interface SalaryInput {
  basicSalary: number;
  hra: number;
  allowances: number;
  bonus: number;
  deductions: number;
  monthlySalary: number;
  overtimePerHour: number;
  effectiveFrom: string;
  createdBy: string;
}

export interface SalaryRecord {
  id: string;
  companyId: string;
  userId: string;
  userName: string | null;
  role: string | null;
  basicSalary: number;
  hra: number;
  allowances: number;
  bonus: number;
  deductions: number;
  monthlySalary: number;
  netSalary: number;
  overtimePerHour: number;
  effectiveFrom: string;
  createdBy: string;
  createdAt: string;
}

export interface PayslipRecord {
  id: string;
  companyId: string;
  userId: string;
  userName: string | null;
  role: string | null;
  year: number;
  month: number;
  basicSalary: number;
  hra: number;
  allowances: number;
  bonus: number;
  deductions: number;
  monthlySalary: number;
  netSalary: number;
  earnedBasic: number;
  earnedHra: number;
  earnedAllowances: number;
  earnedBonus: number;
  appliedDeductions: number;
  attendanceDeduction: number;
  overtimePerHour: number;
  workingDays: number;
  presentDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  absentDays: number;
  weeklyOffDays: number;
  holidayDays: number;
  payableDays: number;
  overtimeMinutes: number;
  overtimePay: number;
  grossPay: number;
  deduction: number;
  netPay: number;
  status: PayslipStatus;
  generatedBy: string;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
}
