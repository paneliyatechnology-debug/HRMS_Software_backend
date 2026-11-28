export const PAYROLL_ROLES = ['EMPLOYEE', 'HR', 'MANAGER', 'SUPERVISOR'] as const;

export type PayrollStatus = 'Pending' | 'Approved' | 'Rejected' | 'Paid' | 'On Hold';

export interface SalaryStructureRecord {
  id: string;
  companyId: string;
  userId: string;
  userName?: string | null;
  userEmail?: string | null;
  departmentName?: string | null;
  role?: string | null;
  monthlySalary: number;
  basicSalary: number;
  hra: number;
  da: number;
  otherAllowances: number;
  travelAllowance: number;
  medicalAllowance: number;
  bonus: number;
  incentives: number;
  otherEarnings: number;
  overtimeRate: number;
  workingHoursPerDay: number;
  workingDaysPerMonth: number;
  monthlyWorkingHours: number;
  pfApplicable: boolean;
  pfWage: number;
  pfWageCeiling: number;
  employeePfRate: number;
  employerPfRate: number;
  loanDeduction: number;
  advanceSalaryDeduction: number;
  professionalTax: number;
  tds: number;
  otherDeductions: number;
  effectiveFrom: string;
  isSalaryHeld: boolean;
  holdReason: string | null;
  heldBy: string | null;
  heldAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SalaryStructureInput {
  userId: string;
  monthlySalary: number;
  basicSalary?: number;
  hra?: number;
  da?: number;
  otherAllowances?: number;
  travelAllowance?: number;
  medicalAllowance?: number;
  bonus?: number;
  incentives?: number;
  otherEarnings?: number;
  overtimeRate?: number;
  workingHoursPerDay?: number;
  workingDaysPerMonth?: number;
  monthlyWorkingHours?: number;
  pfApplicable?: boolean;
  pfWage?: number;
  pfWageCeiling?: number;
  employeePfRate?: number;
  employerPfRate?: number;
  loanDeduction?: number;
  advanceSalaryDeduction?: number;
  professionalTax?: number;
  tds?: number;
  otherDeductions?: number;
  effectiveFrom?: string;
  reason?: string;
}

export interface SalaryRevisionRecord {
  id: string;
  companyId: string;
  userId: string;
  structureId: string;
  previousMonthlySalary: number;
  newMonthlySalary: number;
  effectiveFrom: string;
  updatedBy: string;
  updatedByName?: string | null;
  reason: string | null;
  createdAt: string;
}

export interface AdvanceSalaryRecord {
  id: string;
  companyId: string;
  userId: string;
  userName?: string | null;
  departmentName?: string | null;
  amount: number;
  recoveredAmount: number;
  pendingAmount: number;
  recoveryPerMonth: number;
  advanceDate: string;
  reason: string | null;
  status: 'Pending' | 'Partially Recovered' | 'Recovered' | 'Cancelled';
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdvanceRecoveryRecord {
  id: string;
  companyId: string;
  advanceId: string;
  payrollId: string | null;
  userId: string;
  userName?: string | null;
  amount: number;
  recoveryDate: string;
  isManual: boolean;
  note: string | null;
  actorId: string | null;
  createdAt: string;
}

export interface PayrollHoldLogRecord {
  id: string;
  companyId: string;
  userId: string;
  userName?: string | null;
  structureId: string | null;
  payrollId: string | null;
  action: 'Held' | 'Released';
  reason: string | null;
  actorId: string;
  actorName?: string | null;
  createdAt: string;
}

export interface PayrollRecord {
  id: string;
  companyId: string;
  companyName?: string | null;
  userId: string;
  userName: string | null;
  userEmail?: string | null;
  departmentName?: string | null;
  designation?: string | null;
  year: number;
  month: number;
  payrollMonth: string;
  periodStart?: string | null;
  periodEnd?: string | null;
  version?: number;
  monthlySalary: number;
  workingHoursPerDay: number;
  workingDaysPerMonth: number;
  monthlyWorkingHours: number;
  hourlyRate: number;
  workingDays?: number;
  presentDays?: number;
  actualWorkingHours: number;
  regularWorkingHours?: number;
  overtimeHours: number;
  paidLeaveDays: number;
  paidLeaveHours: number;
  unpaidLeaveDays: number;
  halfDayLeaveCount: number;
  payableHours: number;
  missingCheckoutDays: number;
  earnedBasicSalary: number;
  hra: number;
  da: number;
  otherAllowances: number;
  travelAllowance: number;
  medicalAllowance: number;
  bonus: number;
  incentives: number;
  overtimePay: number;
  otherEarnings: number;
  grossSalary: number;
  pfApplicable: boolean;
  pfWage: number;
  employeePfRate: number;
  employerPfRate: number;
  employeePfAmount: number;
  employerPfAmount: number;
  loanDeduction: number;
  advanceSalaryDeduction: number;
  professionalTax: number;
  tds: number;
  otherDeductions: number;
  totalDeductions: number;
  netSalary: number;
  status: PayrollStatus;
  isHeld: boolean;
  holdReason: string | null;
  heldAt: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  paidAt: string | null;
  paymentMethod?: string | null;
  paymentReference?: string | null;
  paymentNotes?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PayrollDashboardSummary {
  year: number;
  month: number;
  totalEmployees: number;
  totalMonthlyPayroll: number;
  totalGrossSalary: number;
  totalNetSalary: number;
  totalPfDeduction: number;
  totalEmployerPf: number;
  totalAdvanceRecovery: number;
  totalPaidPayroll: number;
  pendingPayroll: number;
  heldPayroll: number;
  paidCount: number;
  pendingCount: number;
  approvedCount: number;
  rejectedCount: number;
  heldCount: number;
}
