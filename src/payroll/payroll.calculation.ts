import { indiaToday } from '../attendance/attendance.logic.js';
import type { SalaryStructureRecord } from './payroll.model.js';

export interface AttendanceDayInput {
  workDate: string;
  status: string;
  totalMinutes: number;
  overtimeMinutes: number;
  missingPunch: boolean;
  checkInAt?: string | Date | null;
  checkOutAt?: string | Date | null;
  punches?: Array<{
    type: string;
    punchedAt: string | Date;
  }>;
}

export interface LeaveDayInput {
  date: string;
  portion: string;
  leaveType: string | null;
  status: string;
}

export interface CalculatedPayrollBreakdown {
  hourlyRate: number;
  workingDays: number;
  presentDays: number;
  actualWorkingHours: number;
  regularWorkingHours: number;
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
  pfWage: number;
  employeePfAmount: number;
  employerPfAmount: number;
  loanDeduction: number;
  advanceSalaryDeduction: number;
  professionalTax: number;
  tds: number;
  otherDeductions: number;
  totalDeductions: number;
  netSalary: number;
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function isUnpaidLeaveType(leaveType?: string | null): boolean {
  const text = String(leaveType || '').trim().toLowerCase();
  return text.includes('unpaid') || text.includes('lwp') || text.includes('loss of pay');
}

export function computeWorkedMinutesFromDay(day: AttendanceDayInput): {
  workedMinutes: number;
  missingCheckout: boolean;
} {
  const punches = Array.isArray(day.punches) ? [...day.punches] : [];
  if (punches.length > 0) {
    punches.sort((a, b) => new Date(a.punchedAt).getTime() - new Date(b.punchedAt).getTime());
    let totalWorkMs = 0;
    let totalBreakMs = 0;
    let openInMs: number | null = null;
    let openBreakMs: number | null = null;
    let hasMissingOut = false;

    for (const punch of punches) {
      const type = String(punch.type || '').trim().toUpperCase();
      const ts = new Date(punch.punchedAt).getTime();
      if (!Number.isFinite(ts)) continue;
      if (type === 'IN' || type === 'CLOCK_IN') {
        if (openInMs === null) openInMs = ts;
      } else if (type === 'BREAK_START') {
        if (openInMs !== null && openBreakMs === null) openBreakMs = ts;
      } else if (type === 'BREAK_END') {
        if (openBreakMs !== null && ts > openBreakMs) {
          totalBreakMs += ts - openBreakMs;
          openBreakMs = null;
        }
      } else if (type === 'OUT' || type === 'CLOCK_OUT') {
        if (openBreakMs !== null && ts > openBreakMs) {
          totalBreakMs += ts - openBreakMs;
          openBreakMs = null;
        }
        if (openInMs !== null && ts > openInMs) {
          totalWorkMs += ts - openInMs;
          openInMs = null;
        }
      }
    }

    if (openInMs !== null) {
      hasMissingOut = true;
      const isToday = String(day.workDate || '').slice(0, 10) === indiaToday();
      if (isToday) {
        const endTs = openBreakMs !== null ? openBreakMs : Date.now();
        if (endTs > openInMs) {
          totalWorkMs += endTs - openInMs;
        }
      }
    }

    const netMinutes = Math.max(0, Math.round((totalWorkMs - totalBreakMs) / 60000));
    const storedMinutes = Math.max(0, Number(day.totalMinutes || 0));
    const safeMinutes = !hasMissingOut && storedMinutes > 0
      ? storedMinutes
      : netMinutes > 0
        ? netMinutes
        : storedMinutes;
    return {
      workedMinutes: safeMinutes,
      missingCheckout: hasMissingOut || Boolean(day.missingPunch),
    };
  }

  if (day.checkInAt && day.checkOutAt) {
    const start = new Date(day.checkInAt).getTime();
    const end = new Date(day.checkOutAt).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      const diffMins = Math.round((end - start) / 60000);
      const stored = Math.max(0, Number(day.totalMinutes || 0));
      return {
        workedMinutes: stored > 0 ? stored : diffMins,
        missingCheckout: Boolean(day.missingPunch),
      };
    }
  }

  return {
    workedMinutes: Math.max(0, Number(day.totalMinutes || 0)),
    missingCheckout: Boolean(day.missingPunch) || Boolean(day.checkInAt && !day.checkOutAt),
  };
}

export function calculateEmployeePayroll(input: {
  structure: Pick<
    SalaryStructureRecord,
    | 'monthlySalary'
    | 'basicSalary'
    | 'hra'
    | 'da'
    | 'otherAllowances'
    | 'travelAllowance'
    | 'medicalAllowance'
    | 'bonus'
    | 'incentives'
    | 'otherEarnings'
    | 'overtimeRate'
    | 'workingHoursPerDay'
    | 'workingDaysPerMonth'
    | 'monthlyWorkingHours'
    | 'pfApplicable'
    | 'pfWage'
    | 'pfWageCeiling'
    | 'employeePfRate'
    | 'employerPfRate'
    | 'loanDeduction'
    | 'advanceSalaryDeduction'
    | 'professionalTax'
    | 'tds'
    | 'otherDeductions'
  >;
  attendanceDays: AttendanceDayInput[];
  leaveDays: LeaveDayInput[];
  periodStart?: string;
  periodEnd?: string;
  joinedOn?: string | null;
  pendingAdvanceBalance?: number;
  configuredAdvanceRecovery?: number;
}): CalculatedPayrollBreakdown {
  const s = input.structure;
  const hoursPerDay = Math.max(1, Number(s.workingHoursPerDay || 8));
  const daysPerMonth = Math.max(1, Number(s.workingDaysPerMonth || 30));
  const monthlyWorkingHours = Math.max(1, Number(s.monthlyWorkingHours || hoursPerDay * daysPerMonth));
  const monthlySalary = Math.max(0, Number(s.monthlySalary || 0));
  const hourlyRate = round2(monthlySalary / monthlyWorkingHours);

  const uniqueAttendance = new Map<string, AttendanceDayInput>();
  for (const row of input.attendanceDays) {
    const key = String(row.workDate || '').slice(0, 10);
    if (!key) continue;
    if (input.periodStart && key < input.periodStart) continue;
    if (input.periodEnd && key > input.periodEnd) continue;
    if (input.joinedOn && key < input.joinedOn) continue;
    uniqueAttendance.set(key, row);
  }

  let totalWorkedMinutes = 0;
  let totalOvertimeMinutes = 0;
  let missingCheckoutDays = 0;
  let presentDays = 0;
  const shiftMinutes = hoursPerDay * 60;

  for (const day of uniqueAttendance.values()) {
    const { workedMinutes, missingCheckout } = computeWorkedMinutesFromDay(day);
    totalWorkedMinutes += workedMinutes;
    if (workedMinutes > 0 || ['Present', 'Late', 'Half Day'].includes(day.status)) {
      presentDays += day.status === 'Half Day' ? 0.5 : 1;
    }
    if (missingCheckout) missingCheckoutDays += 1;
    const explicitOt = Math.max(0, Number(day.overtimeMinutes || 0));
    const computedOt = workedMinutes > shiftMinutes ? workedMinutes - shiftMinutes : 0;
    totalOvertimeMinutes += Math.max(explicitOt, computedOt);
  }

  presentDays = round2(presentDays);
  const actualWorkingHours = round2(totalWorkedMinutes / 60);
  const overtimeHours = round2(totalOvertimeMinutes / 60);

  const uniqueLeaves = new Map<string, LeaveDayInput>();
  for (const leave of input.leaveDays) {
    const status = String(leave.status || '').trim();
    if (status !== 'Approved') continue;
    const key = String(leave.date || '').slice(0, 10);
    if (!key) continue;
    if (input.periodStart && key < input.periodStart) continue;
    if (input.periodEnd && key > input.periodEnd) continue;
    if (input.joinedOn && key < input.joinedOn) continue;
    uniqueLeaves.set(key, leave);
  }

  let paidLeaveDays = 0;
  let unpaidLeaveDays = 0;
  let halfDayLeaveCount = 0;

  for (const leave of uniqueLeaves.values()) {
    const portion = String(leave.portion || '').toLowerCase();
    const isHalf = portion.includes('half');
    const dayFraction = isHalf ? 0.5 : 1;
    if (isHalf) halfDayLeaveCount += 1;

    if (isUnpaidLeaveType(leave.leaveType)) {
      unpaidLeaveDays += dayFraction;
    } else {
      const att = uniqueAttendance.get(leave.date);
      const alreadyWorkedHours = att ? computeWorkedMinutesFromDay(att).workedMinutes / 60 : 0;
      const leaveHoursTarget = dayFraction * hoursPerDay;
      if (alreadyWorkedHours < leaveHoursTarget) {
        paidLeaveDays += dayFraction;
      }
    }
  }

  paidLeaveDays = round2(paidLeaveDays);
  unpaidLeaveDays = round2(unpaidLeaveDays);
  const paidLeaveHours = round2(paidLeaveDays * hoursPerDay);
  const regularWorkingHours = round2(
    s.overtimeRate > 0 ? Math.max(0, actualWorkingHours - overtimeHours) : actualWorkingHours,
  );
  const payableHours = round2(regularWorkingHours + paidLeaveHours);

  const earnedBasicSalary = round2(payableHours * hourlyRate);
  const overtimePay = round2(overtimeHours * Math.max(0, Number(s.overtimeRate || 0)));
  const ratio = Math.min(1, payableHours / monthlyWorkingHours);

  const hra = round2(Math.max(0, Number(s.hra || 0)) * ratio);
  const da = round2(Math.max(0, Number(s.da || 0)) * ratio);
  const otherAllowances = round2(Math.max(0, Number(s.otherAllowances || 0)) * ratio);
  const travelAllowance = round2(Math.max(0, Number(s.travelAllowance || 0)) * ratio);
  const medicalAllowance = round2(Math.max(0, Number(s.medicalAllowance || 0)) * ratio);
  const bonus = round2(Math.max(0, Number(s.bonus || 0)));
  const incentives = round2(Math.max(0, Number(s.incentives || 0)));
  const otherEarnings = round2(Math.max(0, Number(s.otherEarnings || 0)));

  const grossSalary = round2(
    earnedBasicSalary +
      hra +
      da +
      otherAllowances +
      travelAllowance +
      medicalAllowance +
      bonus +
      incentives +
      overtimePay +
      otherEarnings,
  );

  let pfWage = 0;
  let employeePfAmount = 0;
  let employerPfAmount = 0;
  if (s.pfApplicable) {
    const basePf = Number(s.pfWage || 0) > 0 ? Number(s.pfWage) * ratio : earnedBasicSalary + da;
    const ceiling = Number(s.pfWageCeiling || 0);
    pfWage = round2(ceiling > 0 ? Math.min(basePf, ceiling) : basePf);
    const empRate = Math.max(0, Number(s.employeePfRate ?? 12));
    const erRate = Math.max(0, Number(s.employerPfRate ?? 12));
    employeePfAmount = round2((pfWage * empRate) / 100);
    employerPfAmount = round2((pfWage * erRate) / 100);
  }

  const loanDeduction = round2(Math.max(0, Number(s.loanDeduction || 0)));
  const pendingAdv = Math.max(0, Number(input.pendingAdvanceBalance ?? 0));
  const autoAdvanceRecovery =
    pendingAdv > 0
      ? Math.min(pendingAdv, Math.max(0, Number(input.configuredAdvanceRecovery ?? pendingAdv)))
      : 0;
  const advanceSalaryDeduction = round2(
    autoAdvanceRecovery > 0 ? autoAdvanceRecovery : Math.max(0, Number(s.advanceSalaryDeduction || 0)),
  );
  const professionalTax = round2(Math.max(0, Number(s.professionalTax || 0)));
  const tds = round2(Math.max(0, Number(s.tds || 0)));
  const otherDeductions = round2(Math.max(0, Number(s.otherDeductions || 0)));

  const totalDeductions = round2(
    employeePfAmount +
      loanDeduction +
      advanceSalaryDeduction +
      professionalTax +
      tds +
      otherDeductions,
  );
  const netSalary = round2(Math.max(0, grossSalary - totalDeductions));

  return {
    hourlyRate,
    workingDays: daysPerMonth,
    presentDays,
    actualWorkingHours,
    regularWorkingHours,
    overtimeHours,
    paidLeaveDays,
    paidLeaveHours,
    unpaidLeaveDays,
    halfDayLeaveCount,
    payableHours,
    missingCheckoutDays,
    earnedBasicSalary,
    hra,
    da,
    otherAllowances,
    travelAllowance,
    medicalAllowance,
    bonus,
    incentives,
    overtimePay,
    otherEarnings,
    grossSalary,
    pfWage,
    employeePfAmount,
    employerPfAmount,
    loanDeduction,
    advanceSalaryDeduction,
    professionalTax,
    tds,
    otherDeductions,
    totalDeductions,
    netSalary,
  };
}
