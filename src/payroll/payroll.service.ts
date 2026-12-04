import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import cron, { type ScheduledTask } from 'node-cron';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { db } from '../config/database.js';
import { indiaToday, monthBounds } from '../attendance/attendance.logic.js';
import { calculateEmployeePayroll, round2, type AttendanceDayInput, type LeaveDayInput } from './payroll.calculation.js';
import {
  PAYROLL_ROLES,
  type AdvanceRecoveryRecord,
  type AdvanceSalaryRecord,
  type PayrollDashboardSummary,
  type PayrollHoldLogRecord,
  type PayrollRecord,
  type SalaryRevisionRecord,
  type SalaryStructureInput,
  type SalaryStructureRecord,
} from './payroll.model.js';

function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  const d = new Date(value as string | Date);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function assertSalaryWriter(role: string, _targetRole?: string) {
  if (!['ADMIN', 'HR', 'SUPER_ADMIN'].includes(String(role || '').toUpperCase())) {
    throw new ForbiddenException('Only Admin or HR can set employee salary.');
  }
}

export function readSalaryFromBody(
  body: Record<string, unknown>,
  _actorId?: string,
  _required = false,
): SalaryStructureInput | null {
  const raw = body.salary;
  if (!raw) return null;
  let parsed: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  } else if (typeof raw === 'object') {
    parsed = raw as Record<string, unknown>;
  }
  if (!parsed) return null;
  const basic = num(parsed.basicSalary ?? parsed.basic);
  const hra = num(parsed.hra);
  const allowances = num(parsed.otherAllowances ?? parsed.allowances);
  const bonus = num(parsed.bonus);
  const gross = num(parsed.monthlySalary ?? parsed.gross, basic + hra + allowances + bonus);
  if (gross <= 0) return null;
  return {
    userId: '',
    monthlySalary: gross,
    basicSalary: basic || round2(gross * 0.5),
    hra,
    otherAllowances: allowances,
    bonus,
    professionalTax: num(parsed.professionalTax ?? parsed.tax),
  };
}

function toSalaryStructure(row: RowDataPacket): SalaryStructureRecord {
  const hoursPerDay = num(row.workingHoursPerDay, 8);
  const daysPerMonth = num(row.workingDaysPerMonth, 30);
  return {
    id: String(row.id),
    companyId: String(row.companyId),
    userId: String(row.userId),
    userName: row.userName ? String(row.userName).trim() : null,
    userEmail: row.userEmail ? String(row.userEmail) : null,
    departmentName: row.departmentName ? String(row.departmentName) : null,
    role: row.role ? String(row.role) : null,
    monthlySalary: num(row.monthlySalary),
    basicSalary: num(row.basicSalary),
    hra: num(row.hra),
    da: num(row.da),
    otherAllowances: num(row.otherAllowances),
    travelAllowance: num(row.travelAllowance),
    medicalAllowance: num(row.medicalAllowance),
    bonus: num(row.bonus),
    incentives: num(row.incentives),
    otherEarnings: num(row.otherEarnings),
    overtimeRate: num(row.overtimeRate),
    workingHoursPerDay: hoursPerDay,
    workingDaysPerMonth: daysPerMonth,
    monthlyWorkingHours: num(row.monthlyWorkingHours, hoursPerDay * daysPerMonth),
    pfApplicable: Boolean(row.pfApplicable),
    pfWage: num(row.pfWage),
    pfWageCeiling: num(row.pfWageCeiling),
    employeePfRate: num(row.employeePfRate, 12),
    employerPfRate: num(row.employerPfRate, 12),
    loanDeduction: num(row.loanDeduction),
    advanceSalaryDeduction: num(row.advanceSalaryDeduction),
    professionalTax: num(row.professionalTax),
    tds: num(row.tds),
    otherDeductions: num(row.otherDeductions),
    effectiveFrom: String(row.effectiveFrom || '').slice(0, 10),
    isSalaryHeld: Boolean(row.isSalaryHeld),
    holdReason: row.holdReason ? String(row.holdReason) : null,
    heldBy: row.heldBy ? String(row.heldBy) : null,
    heldAt: toIso(row.heldAt),
    createdAt: toIso(row.createdAt) || new Date().toISOString(),
    updatedAt: toIso(row.updatedAt) || new Date().toISOString(),
  };
}

function toPayrollRecord(row: RowDataPacket): PayrollRecord {
  const year = Number(row.year);
  const month = Number(row.month);
  return {
    id: String(row.id),
    companyId: String(row.companyId),
    companyName: row.companyName ? String(row.companyName) : null,
    userId: String(row.userId),
    userName: row.userName ? String(row.userName).trim() : null,
    userEmail: row.userEmail ? String(row.userEmail) : null,
    departmentName: row.departmentName ? String(row.departmentName) : null,
    designation: row.designation ? String(row.designation) : null,
    year,
    month,
    payrollMonth: `${year}-${String(month).padStart(2, '0')}`,
    periodStart: row.periodStart ? String(row.periodStart).slice(0, 10) : null,
    periodEnd: row.periodEnd ? String(row.periodEnd).slice(0, 10) : null,
    version: Number(row.version || 1),
    monthlySalary: num(row.monthlySalary),
    workingHoursPerDay: num(row.workingHoursPerDay, 8),
    workingDaysPerMonth: num(row.workingDaysPerMonth, 30),
    monthlyWorkingHours: num(row.monthlyWorkingHours, 240),
    hourlyRate: num(row.hourlyRate),
    workingDays: num(row.workingDays, num(row.workingDaysPerMonth, 30)),
    presentDays: num(row.presentDays, 0),
    actualWorkingHours: num(row.actualWorkingHours),
    regularWorkingHours: num(row.regularWorkingHours, num(row.actualWorkingHours)),
    overtimeHours: num(row.overtimeHours),
    paidLeaveDays: num(row.paidLeaveDays),
    paidLeaveHours: num(row.paidLeaveHours),
    unpaidLeaveDays: num(row.unpaidLeaveDays),
    halfDayLeaveCount: num(row.halfDayLeaveCount),
    payableHours: num(row.payableHours),
    missingCheckoutDays: num(row.missingCheckoutDays),
    earnedBasicSalary: num(row.earnedBasicSalary),
    hra: num(row.hra),
    da: num(row.da),
    otherAllowances: num(row.otherAllowances),
    travelAllowance: num(row.travelAllowance),
    medicalAllowance: num(row.medicalAllowance),
    bonus: num(row.bonus),
    incentives: num(row.incentives),
    overtimePay: num(row.overtimePay),
    otherEarnings: num(row.otherEarnings),
    grossSalary: num(row.grossSalary),
    pfApplicable: Boolean(row.pfApplicable),
    pfWage: num(row.pfWage),
    employeePfRate: num(row.employeePfRate),
    employerPfRate: num(row.employerPfRate),
    employeePfAmount: num(row.employeePfAmount),
    employerPfAmount: num(row.employerPfAmount),
    loanDeduction: num(row.loanDeduction),
    advanceSalaryDeduction: num(row.advanceSalaryDeduction),
    professionalTax: num(row.professionalTax),
    tds: num(row.tds),
    otherDeductions: num(row.otherDeductions),
    totalDeductions: num(row.totalDeductions),
    netSalary: num(row.netSalary),
    status: String(row.status) as PayrollRecord['status'],
    isHeld: Boolean(row.isHeld),
    holdReason: row.holdReason ? String(row.holdReason) : null,
    heldAt: toIso(row.heldAt),
    approvedAt: toIso(row.approvedAt),
    rejectedAt: toIso(row.rejectedAt),
    rejectionReason: row.rejectionReason ? String(row.rejectionReason) : null,
    paidAt: toIso(row.paidAt),
    paymentMethod: row.paymentMethod ? String(row.paymentMethod) : null,
    paymentReference: row.paymentReference ? String(row.paymentReference) : null,
    paymentNotes: row.paymentNotes ? String(row.paymentNotes) : null,
    createdAt: toIso(row.createdAt) || new Date().toISOString(),
    updatedAt: toIso(row.updatedAt) || new Date().toISOString(),
  };
}

function toAdvance(row: RowDataPacket): AdvanceSalaryRecord {
  return {
    id: String(row.id),
    companyId: String(row.companyId),
    userId: String(row.userId),
    userName: row.userName ? String(row.userName).trim() : null,
    departmentName: row.departmentName ? String(row.departmentName) : null,
    amount: num(row.amount),
    recoveredAmount: num(row.recoveredAmount),
    pendingAmount: num(row.pendingAmount),
    recoveryPerMonth: num(row.recoveryPerMonth),
    advanceDate: String(row.advanceDate || '').slice(0, 10),
    reason: row.reason ? String(row.reason) : null,
    status: String(row.status || 'Pending') as AdvanceSalaryRecord['status'],
    createdBy: row.createdBy ? String(row.createdBy) : null,
    createdAt: toIso(row.createdAt) || new Date().toISOString(),
    updatedAt: toIso(row.updatedAt) || new Date().toISOString(),
  };
}

@Injectable()
export class PayrollService implements OnModuleInit, OnModuleDestroy {
  private autoPayrollTask: ScheduledTask | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;

  onModuleInit() {
    this.autoPayrollTask = cron.schedule(
      '5 0 * * *',
      () => {
        void this.runScheduledAutoPayroll();
      },
      { timezone: 'Asia/Kolkata' },
    );
    this.startupTimer = setTimeout(() => {
      void this.runScheduledAutoPayroll();
    }, 5000);
  }

  onModuleDestroy() {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.autoPayrollTask) {
      void this.autoPayrollTask.stop();
      this.autoPayrollTask = null;
    }
  }

  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_salary_structures (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        monthlySalary DECIMAL(12,2) NOT NULL DEFAULT 0,
        basicSalary DECIMAL(12,2) NOT NULL DEFAULT 0,
        hra DECIMAL(12,2) NOT NULL DEFAULT 0,
        da DECIMAL(12,2) NOT NULL DEFAULT 0,
        otherAllowances DECIMAL(12,2) NOT NULL DEFAULT 0,
        travelAllowance DECIMAL(12,2) NOT NULL DEFAULT 0,
        medicalAllowance DECIMAL(12,2) NOT NULL DEFAULT 0,
        bonus DECIMAL(12,2) NOT NULL DEFAULT 0,
        incentives DECIMAL(12,2) NOT NULL DEFAULT 0,
        otherEarnings DECIMAL(12,2) NOT NULL DEFAULT 0,
        overtimeRate DECIMAL(12,2) NOT NULL DEFAULT 0,
        workingHoursPerDay DECIMAL(6,2) NOT NULL DEFAULT 8,
        workingDaysPerMonth INT NOT NULL DEFAULT 30,
        monthlyWorkingHours DECIMAL(8,2) NOT NULL DEFAULT 240,
        pfApplicable TINYINT NOT NULL DEFAULT 1,
        pfWage DECIMAL(12,2) NOT NULL DEFAULT 0,
        pfWageCeiling DECIMAL(12,2) NOT NULL DEFAULT 15000,
        employeePfRate DECIMAL(5,2) NOT NULL DEFAULT 12,
        employerPfRate DECIMAL(5,2) NOT NULL DEFAULT 12,
        loanDeduction DECIMAL(12,2) NOT NULL DEFAULT 0,
        advanceSalaryDeduction DECIMAL(12,2) NOT NULL DEFAULT 0,
        professionalTax DECIMAL(12,2) NOT NULL DEFAULT 0,
        tds DECIMAL(12,2) NOT NULL DEFAULT 0,
        otherDeductions DECIMAL(12,2) NOT NULL DEFAULT 0,
        effectiveFrom CHAR(10) NOT NULL,
        isSalaryHeld TINYINT NOT NULL DEFAULT 0,
        holdReason VARCHAR(255) NULL,
        heldBy VARCHAR(36) NULL,
        heldAt DATETIME NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_payroll_struct_user (companyId, userId),
        KEY idx_payroll_struct_company (companyId)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_records (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        year INT NOT NULL,
        month INT NOT NULL,
        periodStart CHAR(10) NULL,
        periodEnd CHAR(10) NULL,
        version INT NOT NULL DEFAULT 1,
        monthlySalary DECIMAL(12,2) NOT NULL DEFAULT 0,
        workingHoursPerDay DECIMAL(6,2) NOT NULL DEFAULT 8,
        workingDaysPerMonth INT NOT NULL DEFAULT 30,
        monthlyWorkingHours DECIMAL(8,2) NOT NULL DEFAULT 240,
        hourlyRate DECIMAL(12,2) NOT NULL DEFAULT 0,
        workingDays INT NOT NULL DEFAULT 30,
        presentDays DECIMAL(6,2) NOT NULL DEFAULT 0,
        actualWorkingHours DECIMAL(10,2) NOT NULL DEFAULT 0,
        regularWorkingHours DECIMAL(10,2) NOT NULL DEFAULT 0,
        overtimeHours DECIMAL(10,2) NOT NULL DEFAULT 0,
        paidLeaveDays DECIMAL(6,2) NOT NULL DEFAULT 0,
        paidLeaveHours DECIMAL(10,2) NOT NULL DEFAULT 0,
        unpaidLeaveDays DECIMAL(6,2) NOT NULL DEFAULT 0,
        halfDayLeaveCount INT NOT NULL DEFAULT 0,
        payableHours DECIMAL(10,2) NOT NULL DEFAULT 0,
        missingCheckoutDays INT NOT NULL DEFAULT 0,
        earnedBasicSalary DECIMAL(12,2) NOT NULL DEFAULT 0,
        hra DECIMAL(12,2) NOT NULL DEFAULT 0,
        da DECIMAL(12,2) NOT NULL DEFAULT 0,
        otherAllowances DECIMAL(12,2) NOT NULL DEFAULT 0,
        travelAllowance DECIMAL(12,2) NOT NULL DEFAULT 0,
        medicalAllowance DECIMAL(12,2) NOT NULL DEFAULT 0,
        bonus DECIMAL(12,2) NOT NULL DEFAULT 0,
        incentives DECIMAL(12,2) NOT NULL DEFAULT 0,
        overtimePay DECIMAL(12,2) NOT NULL DEFAULT 0,
        otherEarnings DECIMAL(12,2) NOT NULL DEFAULT 0,
        grossSalary DECIMAL(12,2) NOT NULL DEFAULT 0,
        pfApplicable TINYINT NOT NULL DEFAULT 1,
        pfWage DECIMAL(12,2) NOT NULL DEFAULT 0,
        employeePfRate DECIMAL(5,2) NOT NULL DEFAULT 12,
        employerPfRate DECIMAL(5,2) NOT NULL DEFAULT 12,
        employeePfAmount DECIMAL(12,2) NOT NULL DEFAULT 0,
        employerPfAmount DECIMAL(12,2) NOT NULL DEFAULT 0,
        loanDeduction DECIMAL(12,2) NOT NULL DEFAULT 0,
        advanceSalaryDeduction DECIMAL(12,2) NOT NULL DEFAULT 0,
        professionalTax DECIMAL(12,2) NOT NULL DEFAULT 0,
        tds DECIMAL(12,2) NOT NULL DEFAULT 0,
        otherDeductions DECIMAL(12,2) NOT NULL DEFAULT 0,
        totalDeductions DECIMAL(12,2) NOT NULL DEFAULT 0,
        netSalary DECIMAL(12,2) NOT NULL DEFAULT 0,
        status ENUM('Pending','Approved','Rejected','Paid','On Hold') NOT NULL DEFAULT 'Pending',
        isHeld TINYINT NOT NULL DEFAULT 0,
        holdReason VARCHAR(255) NULL,
        heldBy VARCHAR(36) NULL,
        heldAt DATETIME NULL,
        generatedBy VARCHAR(36) NULL,
        approvedBy VARCHAR(36) NULL,
        approvedAt DATETIME NULL,
        rejectedBy VARCHAR(36) NULL,
        rejectedAt DATETIME NULL,
        rejectionReason VARCHAR(255) NULL,
        paidBy VARCHAR(36) NULL,
        paidAt DATETIME NULL,
        paymentMethod VARCHAR(60) NULL,
        paymentReference VARCHAR(120) NULL,
        paymentNotes VARCHAR(255) NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_payroll_emp_period (companyId, userId, year, month),
        KEY idx_payroll_company_period (companyId, year, month),
        KEY idx_payroll_user (userId)
      )
    `);
    for (const col of [
      'ALTER TABLE payroll_records ADD COLUMN periodStart CHAR(10) NULL AFTER month',
      'ALTER TABLE payroll_records ADD COLUMN periodEnd CHAR(10) NULL AFTER periodStart',
      'ALTER TABLE payroll_records ADD COLUMN version INT NOT NULL DEFAULT 1 AFTER periodEnd',
      'ALTER TABLE payroll_records ADD COLUMN workingDays INT NOT NULL DEFAULT 30 AFTER hourlyRate',
      'ALTER TABLE payroll_records ADD COLUMN presentDays DECIMAL(6,2) NOT NULL DEFAULT 0 AFTER workingDays',
      'ALTER TABLE payroll_records ADD COLUMN regularWorkingHours DECIMAL(10,2) NOT NULL DEFAULT 0 AFTER actualWorkingHours',
      'ALTER TABLE payroll_records ADD COLUMN paymentMethod VARCHAR(60) NULL AFTER paidAt',
      'ALTER TABLE payroll_records ADD COLUMN paymentReference VARCHAR(120) NULL AFTER paymentMethod',
      'ALTER TABLE payroll_records ADD COLUMN paymentNotes VARCHAR(255) NULL AFTER paymentReference',
    ]) {
      try {
        await db.query(col);
      } catch (error: any) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_salary_revisions (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        structureId VARCHAR(36) NOT NULL,
        previousMonthlySalary DECIMAL(12,2) NOT NULL DEFAULT 0,
        newMonthlySalary DECIMAL(12,2) NOT NULL DEFAULT 0,
        effectiveFrom CHAR(10) NOT NULL,
        updatedBy VARCHAR(36) NOT NULL,
        reason VARCHAR(255) NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_salary_rev_user (companyId, userId, createdAt)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_advances (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        amount DECIMAL(12,2) NOT NULL,
        recoveredAmount DECIMAL(12,2) NOT NULL DEFAULT 0,
        pendingAmount DECIMAL(12,2) NOT NULL,
        recoveryPerMonth DECIMAL(12,2) NOT NULL DEFAULT 0,
        advanceDate CHAR(10) NOT NULL,
        reason VARCHAR(255) NULL,
        status ENUM('Pending','Partially Recovered','Recovered','Cancelled') NOT NULL DEFAULT 'Pending',
        createdBy VARCHAR(36) NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_advances_company_user (companyId, userId, status)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_advance_recoveries (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        advanceId VARCHAR(36) NOT NULL,
        payrollId VARCHAR(36) NULL,
        userId VARCHAR(36) NOT NULL,
        amount DECIMAL(12,2) NOT NULL,
        recoveryDate CHAR(10) NOT NULL,
        isManual TINYINT NOT NULL DEFAULT 0,
        note VARCHAR(255) NULL,
        actorId VARCHAR(36) NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_adv_rec_advance (advanceId, createdAt),
        KEY idx_adv_rec_payroll (payrollId)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_hold_logs (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        structureId VARCHAR(36) NULL,
        payrollId VARCHAR(36) NULL,
        action ENUM('Held','Released') NOT NULL,
        reason VARCHAR(255) NULL,
        actorId VARCHAR(36) NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_hold_logs_company (companyId, createdAt)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_record_versions (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        payrollId VARCHAR(36) NOT NULL,
        version INT NOT NULL,
        snapshotJson LONGTEXT NOT NULL,
        actorId VARCHAR(36) NULL,
        reason VARCHAR(255) NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_payroll_versions (payrollId, version)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_payment_logs (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        payrollId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        amount DECIMAL(12,2) NOT NULL,
        paymentMethod VARCHAR(60) NOT NULL,
        paymentReference VARCHAR(120) NULL,
        paymentDate CHAR(10) NOT NULL,
        notes VARCHAR(255) NULL,
        actorId VARCHAR(36) NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_payment_logs_company (companyId, createdAt)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_audit_logs (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        payrollId VARCHAR(36) NULL,
        userId VARCHAR(36) NULL,
        actorId VARCHAR(36) NOT NULL,
        action VARCHAR(60) NOT NULL,
        details VARCHAR(500) NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_payroll_audit_company (companyId, createdAt)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS user_banks (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        bankName VARCHAR(120) NOT NULL,
        accountHolderName VARCHAR(120) NOT NULL,
        accountNumber VARCHAR(60) NOT NULL,
        ifsc VARCHAR(30) NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_user_bank (userId)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_bank_dates (
        companyId VARCHAR(36) NOT NULL,
        openDate CHAR(10) NOT NULL,
        setBy VARCHAR(36) NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (companyId)
      )
    `);
  }

  private async logAudit(
    companyId: string,
    actorId: string,
    action: string,
    details: string,
    payrollId?: string,
    userId?: string,
  ) {
    await db.query(
      'INSERT INTO payroll_audit_logs (id, companyId, payrollId, userId, actorId, action, details, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), companyId, payrollId || null, userId || null, actorId, action, details.slice(0, 500), new Date()],
    );
  }

  async createSalary(companyId: string, userId: string, _actorRole: string, input: SalaryStructureInput) {
    return this.saveSalaryStructure(companyId, userId, { ...input, userId });
  }

  async ensureBaseSalary(_companyId: string, _userId: string, _actorId: string) {
    return null;
  }

  async listSalaryStructures(companyId: string): Promise<SalaryStructureRecord[]> {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT s.*,
              TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
              u.email AS userEmail,
              u.role AS role,
              d.name AS departmentName
       FROM payroll_salary_structures s
       INNER JOIN users u ON u.id = s.userId AND u.deletedAt IS NULL
       LEFT JOIN departments d ON d.id = u.departmentId
       WHERE s.companyId = ?
       ORDER BY u.firstName ASC, u.lastName ASC`,
      [companyId],
    );
    return rows.map(toSalaryStructure);
  }

  async getSalaryStructure(companyId: string, idOrUserId: string): Promise<SalaryStructureRecord> {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT s.*,
              TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
              u.email AS userEmail,
              u.role AS role,
              d.name AS departmentName
       FROM payroll_salary_structures s
       INNER JOIN users u ON u.id = s.userId AND u.deletedAt IS NULL
       LEFT JOIN departments d ON d.id = u.departmentId
       WHERE s.companyId = ? AND (s.id = ? OR s.userId = ?)
       LIMIT 1`,
      [companyId, idOrUserId, idOrUserId],
    );
    if (!rows[0]) throw new NotFoundException('Salary structure not found.');
    return toSalaryStructure(rows[0]);
  }

  async saveSalaryStructure(companyId: string, actorId: string, input: SalaryStructureInput): Promise<SalaryStructureRecord> {
    const userId = String(input.userId || '').trim();
    if (!userId) throw new BadRequestException('userId is required.');
    const [users] = await db.query<RowDataPacket[]>(
      'SELECT id, role FROM users WHERE id = ? AND companyId = ? AND deletedAt IS NULL LIMIT 1',
      [userId, companyId],
    );
    if (!users[0]) throw new NotFoundException('Employee not found in this company.');

    const monthlySalary = round2(Math.max(0, num(input.monthlySalary)));
    if (monthlySalary <= 0) throw new BadRequestException('monthlySalary must be greater than 0.');

    const workingHoursPerDay = Math.max(1, Math.min(24, num(input.workingHoursPerDay, 8)));
    const workingDaysPerMonth = Math.max(1, Math.min(31, Math.round(num(input.workingDaysPerMonth, 30))));
    const monthlyWorkingHours = round2(
      num(input.monthlyWorkingHours) > 0 ? num(input.monthlyWorkingHours) : workingHoursPerDay * workingDaysPerMonth,
    );
    const basicSalary = round2(num(input.basicSalary, monthlySalary * 0.5));
    const effectiveFrom = String(input.effectiveFrom || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const now = new Date();

    const [existing] = await db.query<RowDataPacket[]>(
      'SELECT id, monthlySalary FROM payroll_salary_structures WHERE companyId = ? AND userId = ? LIMIT 1',
      [companyId, userId],
    );

    const fields = [
      monthlySalary,
      basicSalary,
      round2(num(input.hra)),
      round2(num(input.da)),
      round2(num(input.otherAllowances)),
      round2(num(input.travelAllowance)),
      round2(num(input.medicalAllowance)),
      round2(num(input.bonus)),
      round2(num(input.incentives)),
      round2(num(input.otherEarnings)),
      round2(num(input.overtimeRate)),
      workingHoursPerDay,
      workingDaysPerMonth,
      monthlyWorkingHours,
      input.pfApplicable === false ? 0 : 1,
      round2(num(input.pfWage, basicSalary)),
      round2(num(input.pfWageCeiling, 15000)),
      round2(num(input.employeePfRate, 12)),
      round2(num(input.employerPfRate, 12)),
      round2(num(input.loanDeduction)),
      round2(num(input.advanceSalaryDeduction)),
      round2(num(input.professionalTax)),
      round2(num(input.tds)),
      round2(num(input.otherDeductions)),
      effectiveFrom,
    ];

    if (existing[0]) {
      const prevMonthly = num(existing[0].monthlySalary);
      await db.query(
        `UPDATE payroll_salary_structures
         SET monthlySalary = ?, basicSalary = ?, hra = ?, da = ?, otherAllowances = ?, travelAllowance = ?,
             medicalAllowance = ?, bonus = ?, incentives = ?, otherEarnings = ?, overtimeRate = ?,
             workingHoursPerDay = ?, workingDaysPerMonth = ?, monthlyWorkingHours = ?,
             pfApplicable = ?, pfWage = ?, pfWageCeiling = ?, employeePfRate = ?, employerPfRate = ?,
             loanDeduction = ?, advanceSalaryDeduction = ?, professionalTax = ?, tds = ?, otherDeductions = ?,
             effectiveFrom = ?, updatedAt = ?
         WHERE id = ? AND companyId = ?`,
        [...fields, now, existing[0].id, companyId],
      );
      await db.query(
        `INSERT INTO payroll_salary_revisions
          (id, companyId, userId, structureId, previousMonthlySalary, newMonthlySalary, effectiveFrom, updatedBy, reason, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          companyId,
          userId,
          String(existing[0].id),
          prevMonthly,
          monthlySalary,
          effectiveFrom,
          actorId,
          input.reason?.trim() ? input.reason.trim().slice(0, 255) : 'Salary structure updated',
          now,
        ],
      );
      await this.logAudit(companyId, actorId, 'SALARY_STRUCTURE_UPDATED', `Updated salary structure for user ${userId}`, undefined, userId);
      return this.getSalaryStructure(companyId, String(existing[0].id));
    }

    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO payroll_salary_structures
        (id, companyId, userId, monthlySalary, basicSalary, hra, da, otherAllowances, travelAllowance,
         medicalAllowance, bonus, incentives, otherEarnings, overtimeRate, workingHoursPerDay, workingDaysPerMonth,
         monthlyWorkingHours, pfApplicable, pfWage, pfWageCeiling, employeePfRate, employerPfRate,
         loanDeduction, advanceSalaryDeduction, professionalTax, tds, otherDeductions, effectiveFrom, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, companyId, userId, ...fields, now, now],
    );
    await db.query(
      `INSERT INTO payroll_salary_revisions
        (id, companyId, userId, structureId, previousMonthlySalary, newMonthlySalary, effectiveFrom, updatedBy, reason, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), companyId, userId, id, 0, monthlySalary, effectiveFrom, actorId, 'Initial salary structure', now],
    );
    await this.logAudit(companyId, actorId, 'SALARY_STRUCTURE_CREATED', `Created salary structure for user ${userId}`, undefined, userId);
    return this.getSalaryStructure(companyId, id);
  }

  async getSalaryRevisions(companyId: string, idOrUserId: string): Promise<SalaryRevisionRecord[]> {
    const struct = await this.getSalaryStructure(companyId, idOrUserId);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT r.*, TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS updatedByName
       FROM payroll_salary_revisions r
       LEFT JOIN users u ON u.id = r.updatedBy
       WHERE r.companyId = ? AND r.userId = ?
       ORDER BY r.createdAt DESC`,
      [companyId, struct.userId],
    );
    return rows.map((row) => ({
      id: String(row.id),
      companyId: String(row.companyId),
      userId: String(row.userId),
      structureId: String(row.structureId),
      previousMonthlySalary: num(row.previousMonthlySalary),
      newMonthlySalary: num(row.newMonthlySalary),
      effectiveFrom: String(row.effectiveFrom || '').slice(0, 10),
      updatedBy: String(row.updatedBy),
      updatedByName: row.updatedByName ? String(row.updatedByName).trim() : null,
      reason: row.reason ? String(row.reason) : null,
      createdAt: toIso(row.createdAt) || new Date().toISOString(),
    }));
  }

  async deleteSalaryStructure(companyId: string, actorId: string, id: string) {
    const existing = await this.getSalaryStructure(companyId, id);
    await db.query('DELETE FROM payroll_salary_structures WHERE id = ? AND companyId = ?', [existing.id, companyId]);
    await this.logAudit(
      companyId,
      actorId,
      'SALARY_STRUCTURE_DELETED',
      `Deleted salary structure for ${existing.userName || existing.userId}`,
      undefined,
      existing.userId,
    );
    return { message: 'Salary structure deleted.' };
  }

  async toggleEmployeeSalaryHold(
    companyId: string,
    actorId: string,
    userIdOrStructId: string,
    hold: boolean,
    reason?: string,
  ): Promise<SalaryStructureRecord> {
    const struct = await this.getSalaryStructure(companyId, userIdOrStructId);
    const cleanReason = hold ? String(reason || 'Salary placed on administrative hold.').trim().slice(0, 255) : null;
    const now = new Date();
    await db.query(
      `UPDATE payroll_salary_structures
       SET isSalaryHeld = ?, holdReason = ?, heldBy = ?, heldAt = ?, updatedAt = ?
       WHERE id = ? AND companyId = ?`,
      [hold ? 1 : 0, cleanReason, hold ? actorId : null, hold ? now : null, now, struct.id, companyId],
    );
    if (hold) {
      await db.query(
        `UPDATE payroll_records
         SET isHeld = 1, holdReason = ?, heldBy = ?, heldAt = ?, status = 'On Hold', updatedAt = ?
         WHERE companyId = ? AND userId = ? AND status <> 'Paid'`,
        [cleanReason, actorId, now, now, companyId, struct.userId],
      );
    } else {
      await db.query(
        `UPDATE payroll_records
         SET isHeld = 0, holdReason = NULL, heldBy = NULL, heldAt = NULL,
             status = IF(status = 'On Hold', 'Pending', status), updatedAt = ?
         WHERE companyId = ? AND userId = ? AND status <> 'Paid'`,
        [now, companyId, struct.userId],
      );
    }
    await db.query(
      'INSERT INTO payroll_hold_logs (id, companyId, userId, structureId, payrollId, action, reason, actorId, createdAt) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)',
      [crypto.randomUUID(), companyId, struct.userId, struct.id, hold ? 'Held' : 'Released', cleanReason, actorId, now],
    );
    await this.logAudit(
      companyId,
      actorId,
      hold ? 'SALARY_HELD' : 'SALARY_RELEASED',
      `${hold ? 'Held' : 'Released'} salary for ${struct.userName || struct.userId}${cleanReason ? `: ${cleanReason}` : ''}`,
      undefined,
      struct.userId,
    );
    return this.getSalaryStructure(companyId, struct.id);
  }

  async getHoldHistory(companyId: string, userId?: string): Promise<PayrollHoldLogRecord[]> {
    const params: string[] = [companyId];
    let where = 'h.companyId = ?';
    if (userId) {
      where += ' AND h.userId = ?';
      params.push(userId);
    }
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT h.*,
              TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
              TRIM(CONCAT(IFNULL(a.firstName, ''), ' ', IFNULL(a.lastName, ''))) AS actorName
       FROM payroll_hold_logs h
       LEFT JOIN users u ON u.id = h.userId
       LEFT JOIN users a ON a.id = h.actorId
       WHERE ${where}
       ORDER BY h.createdAt DESC
       LIMIT 100`,
      params,
    );
    return rows.map((row) => ({
      id: String(row.id),
      companyId: String(row.companyId),
      userId: String(row.userId),
      userName: row.userName ? String(row.userName).trim() : null,
      structureId: row.structureId ? String(row.structureId) : null,
      payrollId: row.payrollId ? String(row.payrollId) : null,
      action: String(row.action) as 'Held' | 'Released',
      reason: row.reason ? String(row.reason) : null,
      actorId: String(row.actorId),
      actorName: row.actorName ? String(row.actorName).trim() : null,
      createdAt: toIso(row.createdAt) || new Date().toISOString(),
    }));
  }

  async listAdvances(companyId: string, userId?: string): Promise<AdvanceSalaryRecord[]> {
    const params: string[] = [companyId];
    let where = 'a.companyId = ?';
    if (userId) {
      where += ' AND a.userId = ?';
      params.push(userId);
    }
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT a.*,
              TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
              d.name AS departmentName
       FROM payroll_advances a
       LEFT JOIN users u ON u.id = a.userId
       LEFT JOIN departments d ON d.id = u.departmentId
       WHERE ${where}
       ORDER BY a.createdAt DESC`,
      params,
    );
    return rows.map(toAdvance);
  }

  async createAdvance(
    companyId: string,
    actorId: string,
    input: { userId: string; amount: number; recoveryPerMonth?: number; advanceDate?: string; reason?: string },
  ): Promise<AdvanceSalaryRecord> {
    const userId = String(input.userId || '').trim();
    if (!userId) throw new BadRequestException('userId is required.');
    const [users] = await db.query<RowDataPacket[]>(
      'SELECT id, firstName, lastName FROM users WHERE id = ? AND companyId = ? AND deletedAt IS NULL LIMIT 1',
      [userId, companyId],
    );
    if (!users[0]) throw new NotFoundException('Employee not found.');

    const amount = round2(Math.max(0, num(input.amount)));
    if (amount <= 0) throw new BadRequestException('amount must be greater than 0.');
    const recoveryPerMonth = round2(Math.max(0, num(input.recoveryPerMonth, amount)));
    const advanceDate = String(input.advanceDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const reason = input.reason?.trim() ? input.reason.trim().slice(0, 255) : null;
    const id = crypto.randomUUID();
    const now = new Date();
    await db.query(
      `INSERT INTO payroll_advances
        (id, companyId, userId, amount, recoveredAmount, pendingAmount, recoveryPerMonth, advanceDate, reason, status, createdBy, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 'Pending', ?, ?, ?)`,
      [id, companyId, userId, amount, amount, recoveryPerMonth, advanceDate, reason, actorId, now, now],
    );
    await this.logAudit(
      companyId,
      actorId,
      'ADVANCE_CREATED',
      `Issued advance of INR ${amount} to ${users[0].firstName} ${users[0].lastName}`,
      undefined,
      userId,
    );
    const list = await this.listAdvances(companyId, userId);
    return list.find((a) => a.id === id)!;
  }

  async recoverAdvanceManually(
    companyId: string,
    actorId: string,
    advanceId: string,
    amount: number,
    note?: string,
  ) {
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT * FROM payroll_advances WHERE id = ? AND companyId = ? LIMIT 1',
      [advanceId, companyId],
    );
    if (!rows[0]) throw new NotFoundException('Advance record not found.');
    const adv = toAdvance(rows[0]);
    if (adv.pendingAmount <= 0 || adv.status === 'Recovered') {
      throw new BadRequestException('Advance is already fully recovered.');
    }
    const recoverAmt = round2(Math.min(adv.pendingAmount, Math.max(0, num(amount))));
    if (recoverAmt <= 0) throw new BadRequestException('Recovery amount must be greater than 0.');
    const newRecovered = round2(adv.recoveredAmount + recoverAmt);
    const newPending = round2(Math.max(0, adv.amount - newRecovered));
    const nextStatus = newPending <= 0 ? 'Recovered' : 'Partially Recovered';
    const now = new Date();
    await db.query(
      'UPDATE payroll_advances SET recoveredAmount = ?, pendingAmount = ?, status = ?, updatedAt = ? WHERE id = ? AND companyId = ?',
      [newRecovered, newPending, nextStatus, now, advanceId, companyId],
    );
    await db.query(
      `INSERT INTO payroll_advance_recoveries
        (id, companyId, advanceId, payrollId, userId, amount, recoveryDate, isManual, note, actorId, createdAt)
       VALUES (?, ?, ?, NULL, ?, ?, ?, 1, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        companyId,
        advanceId,
        adv.userId,
        recoverAmt,
        now.toISOString().slice(0, 10),
        note?.trim() || 'Manual recovery adjustment',
        actorId,
        now,
      ],
    );
    await this.logAudit(
      companyId,
      actorId,
      'ADVANCE_MANUAL_RECOVERY',
      `Manual advance recovery of INR ${recoverAmt} for advance ${advanceId}`,
      undefined,
      adv.userId,
    );
    const list = await this.listAdvances(companyId, adv.userId);
    return list.find((a) => a.id === advanceId)!;
  }

  async listAdvanceRecoveries(companyId: string, userId?: string): Promise<AdvanceRecoveryRecord[]> {
    const params: string[] = [companyId];
    let where = 'r.companyId = ?';
    if (userId) {
      where += ' AND r.userId = ?';
      params.push(userId);
    }
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT r.*, TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName
       FROM payroll_advance_recoveries r
       LEFT JOIN users u ON u.id = r.userId
       WHERE ${where}
       ORDER BY r.createdAt DESC`,
      params,
    );
    return rows.map((row) => ({
      id: String(row.id),
      companyId: String(row.companyId),
      advanceId: String(row.advanceId),
      payrollId: row.payrollId ? String(row.payrollId) : null,
      userId: String(row.userId),
      userName: row.userName ? String(row.userName).trim() : null,
      amount: num(row.amount),
      recoveryDate: String(row.recoveryDate || '').slice(0, 10),
      isManual: Boolean(row.isManual),
      note: row.note ? String(row.note) : null,
      actorId: row.actorId ? String(row.actorId) : null,
      createdAt: toIso(row.createdAt) || new Date().toISOString(),
    }));
  }

  private async pendingAdvancesByUser(companyId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT * FROM payroll_advances
       WHERE companyId = ? AND pendingAmount > 0 AND status IN ('Pending', 'Partially Recovered')
       ORDER BY advanceDate ASC, createdAt ASC`,
      [companyId],
    );
    const map = new Map<string, AdvanceSalaryRecord[]>();
    for (const row of rows.map(toAdvance)) {
      const list = map.get(row.userId) || [];
      list.push(row);
      map.set(row.userId, list);
    }
    return map;
  }

  private async fetchMonthAttendance(companyId: string, startDate: string, endDate: string) {
    const [attRows] = await db.query<RowDataPacket[]>(
      `SELECT id, userId, DATE_FORMAT(workDate, '%Y-%m-%d') AS workDate, status, totalMinutes, overtimeMinutes, missingPunch, checkInAt, checkOutAt
       FROM attendance
       WHERE companyId = ? AND workDate BETWEEN ? AND ?`,
      [companyId, startDate, endDate],
    );
    const [punchRows] = await db.query<RowDataPacket[]>(
      `SELECT attendanceId, type, punchedAt
       FROM attendance_punches
       WHERE companyId = ? AND workDate BETWEEN ? AND ?
       ORDER BY punchedAt ASC`,
      [companyId, startDate, endDate],
    );
    const punchesByAtt = new Map<string, Array<{ type: string; punchedAt: Date }>>();
    for (const p of punchRows) {
      const list = punchesByAtt.get(String(p.attendanceId)) || [];
      list.push({ type: String(p.type), punchedAt: new Date(p.punchedAt) });
      punchesByAtt.set(String(p.attendanceId), list);
    }
    const byUser = new Map<string, AttendanceDayInput[]>();
    for (const row of attRows) {
      const uid = String(row.userId);
      const list = byUser.get(uid) || [];
      list.push({
        workDate: String(row.workDate).slice(0, 10),
        status: String(row.status || ''),
        totalMinutes: Number(row.totalMinutes || 0),
        overtimeMinutes: Number(row.overtimeMinutes || 0),
        missingPunch: Boolean(row.missingPunch),
        checkInAt: row.checkInAt,
        checkOutAt: row.checkOutAt,
        punches: punchesByAtt.get(String(row.id)) || [],
      });
      byUser.set(uid, list);
    }
    return byUser;
  }

  private async fetchMonthLeaves(companyId: string, startDate: string, endDate: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT r.userId, DATE_FORMAT(d.workDate, '%Y-%m-%d') AS leaveDate, d.dayPortion AS dayPortion, r.leaveType, r.status
       FROM leave_days d
       INNER JOIN leave_requests r ON r.id = d.leaveId
       WHERE r.companyId = ? AND d.workDate BETWEEN ? AND ?`,
      [companyId, startDate, endDate],
    );
    const byUser = new Map<string, LeaveDayInput[]>();
    for (const row of rows) {
      const uid = String(row.userId);
      const list = byUser.get(uid) || [];
      list.push({
        date: String(row.leaveDate).slice(0, 10),
        portion: String(row.dayPortion || 'Full Day'),
        leaveType: row.leaveType ? String(row.leaveType) : null,
        status: String(row.status || 'Pending'),
      });
      byUser.set(uid, list);
    }
    return byUser;
  }

  async previewPayroll(
    companyId: string,
    year: number,
    month: number,
    periodStart?: string,
    periodEnd?: string,
    userIds?: string[],
  ) {
    const bounds = monthBounds(year, month);
    const start = periodStart || bounds.start;
    const end = periodEnd || bounds.end;
    const [structuresAll, attendanceByUser, leavesByUser, advancesByUser] = await Promise.all([
      this.listSalaryStructures(companyId),
      this.fetchMonthAttendance(companyId, start, end),
      this.fetchMonthLeaves(companyId, start, end),
      this.pendingAdvancesByUser(companyId),
    ]);
    const structures = userIds?.length
      ? structuresAll.filter((s) => userIds.includes(s.userId))
      : structuresAll;
    const previews = structures.map((structure) => {
      const userAdvs = advancesByUser.get(structure.userId) || [];
      const pendingBalance = round2(userAdvs.reduce((sum, a) => sum + a.pendingAmount, 0));
      const configuredRecovery = round2(userAdvs.reduce((sum, a) => sum + Math.min(a.pendingAmount, a.recoveryPerMonth || a.pendingAmount), 0));
      const calc = calculateEmployeePayroll({
        structure,
        attendanceDays: attendanceByUser.get(structure.userId) || [],
        leaveDays: leavesByUser.get(structure.userId) || [],
        periodStart: start,
        periodEnd: end,
        pendingAdvanceBalance: pendingBalance,
        configuredAdvanceRecovery: configuredRecovery,
      });
      return {
        userId: structure.userId,
        userName: structure.userName,
        userEmail: structure.userEmail,
        departmentName: structure.departmentName,
        role: structure.role,
        year,
        month,
        periodStart: start,
        periodEnd: end,
        monthlySalary: structure.monthlySalary,
        workingHoursPerDay: structure.workingHoursPerDay,
        workingDaysPerMonth: structure.workingDaysPerMonth,
        monthlyWorkingHours: structure.monthlyWorkingHours,
        pfApplicable: structure.pfApplicable,
        employeePfRate: structure.employeePfRate,
        employerPfRate: structure.employerPfRate,
        isHeld: structure.isSalaryHeld,
        holdReason: structure.holdReason,
        pendingAdvanceBalance: pendingBalance,
        ...calc,
      };
    });
    return { year, month, periodStart: start, periodEnd: end, items: previews };
  }

  async generatePayroll(
    companyId: string,
    actorId: string,
    year: number,
    month: number,
    periodStart?: string,
    periodEnd?: string,
    userIds?: string[],
  ) {
    const bounds = monthBounds(year, month);
    const start = periodStart || bounds.start;
    const end = periodEnd || bounds.end;
    const [structuresAll, attendanceByUser, leavesByUser, advancesByUser] = await Promise.all([
      this.listSalaryStructures(companyId),
      this.fetchMonthAttendance(companyId, start, end),
      this.fetchMonthLeaves(companyId, start, end),
      this.pendingAdvancesByUser(companyId),
    ]);
    const structures = userIds?.length
      ? structuresAll.filter((s) => userIds.includes(s.userId))
      : structuresAll;
    if (!structures.length) {
      throw new BadRequestException('No salary structures configured. Add employee salary structures first.');
    }
    const conn: PoolConnection = await db.getConnection();
    const generated: string[] = [];
    const skippedLocked: Array<{ userId: string; userName: string | null; status: string }> = [];
    const now = new Date();
    try {
      await conn.beginTransaction();
      for (const s of structures) {
        const [existingRows] = await conn.query<RowDataPacket[]>(
          'SELECT * FROM payroll_records WHERE companyId = ? AND userId = ? AND year = ? AND month = ? LIMIT 1',
          [companyId, s.userId, year, month],
        );
        const existing = existingRows[0];
        if (existing && existing.status !== 'Rejected') {
          skippedLocked.push({ userId: s.userId, userName: s.userName ?? null, status: String(existing.status) });
          continue;
        }
        const id = existing ? String(existing.id) : crypto.randomUUID();
        const nextVersion = existing ? Number(existing.version || 1) + 1 : 1;
        if (existing) {
          await conn.query(
            'INSERT INTO payroll_record_versions (id, companyId, payrollId, version, snapshotJson, actorId, reason, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [crypto.randomUUID(), companyId, id, Number(existing.version || 1), JSON.stringify(existing), actorId, 'Recalculated before finalization', now],
          );
        }

        // Prevent duplicate advance recovery for the same payrollId
        const [existingRecoveries] = await conn.query<RowDataPacket[]>(
          'SELECT COALESCE(SUM(amount), 0) AS alreadyRecovered FROM payroll_advance_recoveries WHERE payrollId = ?',
          [id],
        );
        const alreadyRecoveredOnThisPayroll = num(existingRecoveries[0]?.alreadyRecovered, 0);
        const userAdvs = advancesByUser.get(s.userId) || [];
        const pendingBalance = round2(userAdvs.reduce((sum, a) => sum + a.pendingAmount, 0));
        const configuredRecovery = round2(
          userAdvs.reduce((sum, a) => sum + Math.min(a.pendingAmount, a.recoveryPerMonth || a.pendingAmount), 0),
        );

        const calc = calculateEmployeePayroll({
          structure: s,
          attendanceDays: attendanceByUser.get(s.userId) || [],
          leaveDays: leavesByUser.get(s.userId) || [],
          periodStart: start,
          periodEnd: end,
          pendingAdvanceBalance: alreadyRecoveredOnThisPayroll > 0 ? alreadyRecoveredOnThisPayroll : pendingBalance,
          configuredAdvanceRecovery: alreadyRecoveredOnThisPayroll > 0 ? alreadyRecoveredOnThisPayroll : configuredRecovery,
        });

        // Apply advance recovery ledger only if not already recorded for this payrollId
        if (alreadyRecoveredOnThisPayroll === 0 && calc.advanceSalaryDeduction > 0 && userAdvs.length > 0) {
          let remainingToDeduct = calc.advanceSalaryDeduction;
          for (const adv of userAdvs) {
            if (remainingToDeduct <= 0) break;
            const take = round2(Math.min(remainingToDeduct, adv.pendingAmount));
            if (take <= 0) continue;
            const newRec = round2(adv.recoveredAmount + take);
            const newPend = round2(Math.max(0, adv.amount - newRec));
            const advStatus = newPend <= 0 ? 'Recovered' : 'Partially Recovered';
            await conn.query(
              'UPDATE payroll_advances SET recoveredAmount = ?, pendingAmount = ?, status = ?, updatedAt = ? WHERE id = ?',
              [newRec, newPend, advStatus, now, adv.id],
            );
            await conn.query(
              `INSERT INTO payroll_advance_recoveries
                (id, companyId, advanceId, payrollId, userId, amount, recoveryDate, isManual, note, actorId, createdAt)
               VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
              [
                crypto.randomUUID(),
                companyId,
                adv.id,
                id,
                s.userId,
                take,
                end,
                `Auto-recovered in ${year}-${String(month).padStart(2, '0')} payroll`,
                actorId,
                now,
              ],
            );
            remainingToDeduct = round2(remainingToDeduct - take);
          }
        }

        const status = s.isSalaryHeld ? 'On Hold' : 'Pending';
        const cols = [
          start,
          end,
          nextVersion,
          s.monthlySalary,
          s.workingHoursPerDay,
          s.workingDaysPerMonth,
          s.monthlyWorkingHours,
          calc.hourlyRate,
          calc.workingDays,
          calc.presentDays,
          calc.actualWorkingHours,
          calc.regularWorkingHours,
          calc.overtimeHours,
          calc.paidLeaveDays,
          calc.paidLeaveHours,
          calc.unpaidLeaveDays,
          calc.halfDayLeaveCount,
          calc.payableHours,
          calc.missingCheckoutDays,
          calc.earnedBasicSalary,
          calc.hra,
          calc.da,
          calc.otherAllowances,
          calc.travelAllowance,
          calc.medicalAllowance,
          calc.bonus,
          calc.incentives,
          calc.overtimePay,
          calc.otherEarnings,
          calc.grossSalary,
          s.pfApplicable ? 1 : 0,
          calc.pfWage,
          s.employeePfRate,
          s.employerPfRate,
          calc.employeePfAmount,
          calc.employerPfAmount,
          calc.loanDeduction,
          calc.advanceSalaryDeduction,
          calc.professionalTax,
          calc.tds,
          calc.otherDeductions,
          calc.totalDeductions,
          calc.netSalary,
          status,
          s.isSalaryHeld ? 1 : 0,
          s.holdReason || null,
          s.isSalaryHeld ? actorId : null,
          s.isSalaryHeld ? now : null,
          actorId,
        ];
        if (existing) {
          await conn.query(
            `UPDATE payroll_records
             SET periodStart=?, periodEnd=?, version=?, monthlySalary=?, workingHoursPerDay=?, workingDaysPerMonth=?, monthlyWorkingHours=?, hourlyRate=?,
                 workingDays=?, presentDays=?, actualWorkingHours=?, regularWorkingHours=?, overtimeHours=?, paidLeaveDays=?, paidLeaveHours=?, unpaidLeaveDays=?,
                 halfDayLeaveCount=?, payableHours=?, missingCheckoutDays=?, earnedBasicSalary=?, hra=?, da=?,
                 otherAllowances=?, travelAllowance=?, medicalAllowance=?, bonus=?, incentives=?, overtimePay=?,
                 otherEarnings=?, grossSalary=?, pfApplicable=?, pfWage=?, employeePfRate=?, employerPfRate=?,
                 employeePfAmount=?, employerPfAmount=?, loanDeduction=?, advanceSalaryDeduction=?, professionalTax=?,
                 tds=?, otherDeductions=?, totalDeductions=?, netSalary=?, status=?, isHeld=?, holdReason=?,
                 heldBy=?, heldAt=?, generatedBy=?, updatedAt=?
             WHERE id = ?`,
            [...cols, now, id],
          );
        } else {
          await conn.query(
            `INSERT INTO payroll_records
              (id, companyId, userId, year, month, periodStart, periodEnd, version, monthlySalary, workingHoursPerDay, workingDaysPerMonth, monthlyWorkingHours,
               hourlyRate, workingDays, presentDays, actualWorkingHours, regularWorkingHours, overtimeHours, paidLeaveDays, paidLeaveHours, unpaidLeaveDays, halfDayLeaveCount,
               payableHours, missingCheckoutDays, earnedBasicSalary, hra, da, otherAllowances, travelAllowance, medicalAllowance,
               bonus, incentives, overtimePay, otherEarnings, grossSalary, pfApplicable, pfWage, employeePfRate, employerPfRate,
               employeePfAmount, employerPfAmount, loanDeduction, advanceSalaryDeduction, professionalTax, tds, otherDeductions,
               totalDeductions, netSalary, status, isHeld, holdReason, heldBy, heldAt, generatedBy, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, companyId, s.userId, year, month, ...cols, now, now],
          );
        }
        generated.push(id);
      }
      if (generated.length === 0 && skippedLocked.length > 0) {
        throw new BadRequestException(
          `Salary for ${year}-${String(month).padStart(2, '0')} is already generated.`,
        );
      }
      await conn.commit();
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      conn.release();
    }
    await this.logAudit(
      companyId,
      actorId,
      'PAYROLL_GENERATED',
      `Generated ${generated.length} payroll records for ${year}-${String(month).padStart(2, '0')}`,
    );
    const records = await this.listPayrolls(companyId, { year, month });
    return { year, month, periodStart: start, periodEnd: end, generatedCount: generated.length, skippedLocked, records };
  }

  async getPayrollVersions(companyId: string, payrollId: string) {
    await this.getPayrollById(companyId, payrollId);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT v.*, TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS actorName
       FROM payroll_record_versions v
       LEFT JOIN users u ON u.id = v.actorId
       WHERE v.companyId = ? AND v.payrollId = ?
       ORDER BY v.version DESC`,
      [companyId, payrollId],
    );
    return rows.map((row) => ({
      id: String(row.id),
      payrollId: String(row.payrollId),
      version: Number(row.version),
      actorName: row.actorName ? String(row.actorName).trim() : null,
      reason: row.reason ? String(row.reason) : null,
      snapshot: JSON.parse(String(row.snapshotJson || '{}')),
      createdAt: toIso(row.createdAt) || new Date().toISOString(),
    }));
  }

  async adjustPayroll(
    companyId: string,
    actorId: string,
    payrollId: string,
    input: { bonus?: number; otherEarnings?: number; otherDeductions?: number; reason: string },
  ): Promise<PayrollRecord> {
    const record = await this.getPayrollById(companyId, payrollId);
    if (record.status === 'Paid') {
      throw new BadRequestException('Paid payroll cannot be modified.');
    }
    const reason = String(input.reason || '').trim();
    if (!reason) throw new BadRequestException('Adjustment reason is required.');

    const now = new Date();
    await db.query(
      'INSERT INTO payroll_record_versions (id, companyId, payrollId, version, snapshotJson, actorId, reason, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), companyId, payrollId, record.version || 1, JSON.stringify(record), actorId, reason.slice(0, 255), now],
    );

    const bonus = round2(input.bonus !== undefined ? Math.max(0, num(input.bonus)) : record.bonus);
    const otherEarnings = round2(input.otherEarnings !== undefined ? Math.max(0, num(input.otherEarnings)) : record.otherEarnings);
    const otherDeductions = round2(input.otherDeductions !== undefined ? Math.max(0, num(input.otherDeductions)) : record.otherDeductions);

    const grossSalary = round2(
      record.earnedBasicSalary +
        record.hra +
        record.da +
        record.otherAllowances +
        record.travelAllowance +
        record.medicalAllowance +
        bonus +
        record.incentives +
        record.overtimePay +
        otherEarnings,
    );
    const totalDeductions = round2(
      record.employeePfAmount +
        record.loanDeduction +
        record.advanceSalaryDeduction +
        record.professionalTax +
        record.tds +
        otherDeductions,
    );
    const netSalary = round2(Math.max(0, grossSalary - totalDeductions));

    await db.query(
      `UPDATE payroll_records
       SET version = version + 1, bonus = ?, otherEarnings = ?, otherDeductions = ?,
           grossSalary = ?, totalDeductions = ?, netSalary = ?, updatedAt = ?
       WHERE id = ? AND companyId = ?`,
      [bonus, otherEarnings, otherDeductions, grossSalary, totalDeductions, netSalary, now, payrollId, companyId],
    );
    await this.logAudit(companyId, actorId, 'PAYROLL_ADJUSTED', `Adjusted payroll for ${record.userName}: ${reason}`, payrollId, record.userId);
    return this.getPayrollById(companyId, payrollId);
  }

  async listPayrolls(
    companyId: string,
    filter: { year?: number; month?: number; userId?: string; status?: string },
  ): Promise<PayrollRecord[]> {
    const where = ['p.companyId = ?'];
    const params: Array<string | number> = [companyId];
    if (filter.year) {
      where.push('p.year = ?');
      params.push(filter.year);
    }
    if (filter.month) {
      where.push('p.month = ?');
      params.push(filter.month);
    }
    if (filter.userId) {
      where.push('p.userId = ?');
      params.push(filter.userId);
    }
    if (filter.status) {
      where.push('p.status = ?');
      params.push(filter.status);
    }
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT p.*,
              c.name AS companyName,
              TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
              u.email AS userEmail,
              u.role AS designation,
              d.name AS departmentName
       FROM payroll_records p
       LEFT JOIN companies c ON c.id = p.companyId
       LEFT JOIN users u ON u.id = p.userId
       LEFT JOIN departments d ON d.id = u.departmentId
       WHERE ${where.join(' AND ')}
       ORDER BY p.year DESC, p.month DESC, u.firstName ASC`,
      params,
    );
    return rows.map(toPayrollRecord);
  }

  async getPayrollById(companyId: string, id: string): Promise<PayrollRecord> {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT p.*,
              c.name AS companyName,
              TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
              u.email AS userEmail,
              u.role AS designation,
              d.name AS departmentName
       FROM payroll_records p
       LEFT JOIN companies c ON c.id = p.companyId
       LEFT JOIN users u ON u.id = p.userId
       LEFT JOIN departments d ON d.id = u.departmentId
       WHERE p.companyId = ? AND p.id = ?
       LIMIT 1`,
      [companyId, id],
    );
    if (!rows[0]) throw new NotFoundException('Payroll record not found.');
    return toPayrollRecord(rows[0]);
  }

  async approvePayroll(companyId: string, actorId: string, id: string): Promise<PayrollRecord> {
    const record = await this.getPayrollById(companyId, id);
    if (record.isHeld || record.status === 'On Hold') {
      throw new BadRequestException('Cannot approve payroll while salary is on hold. Release the hold first.');
    }
    if (record.status === 'Paid') throw new BadRequestException('Payroll is already paid.');
    const now = new Date();
    await db.query(
      `UPDATE payroll_records SET status = 'Approved', approvedBy = ?, approvedAt = ?, rejectedBy = NULL, rejectedAt = NULL, rejectionReason = NULL, updatedAt = ? WHERE id = ? AND companyId = ?`,
      [actorId, now, now, id, companyId],
    );
    await this.logAudit(companyId, actorId, 'PAYROLL_APPROVED', `Approved payroll for ${record.userName || record.userId}`, id, record.userId);
    return this.getPayrollById(companyId, id);
  }

  async rejectPayroll(companyId: string, actorId: string, id: string, reason?: string): Promise<PayrollRecord> {
    const record = await this.getPayrollById(companyId, id);
    if (record.status === 'Paid') throw new BadRequestException('Paid payroll cannot be rejected.');
    const now = new Date();
    const cleanReason = String(reason || 'Rejected during payroll review.').trim().slice(0, 255);
    await db.query(
      `UPDATE payroll_records SET status = 'Rejected', rejectedBy = ?, rejectedAt = ?, rejectionReason = ?, updatedAt = ? WHERE id = ? AND companyId = ?`,
      [actorId, now, cleanReason, now, id, companyId],
    );
    await this.logAudit(companyId, actorId, 'PAYROLL_REJECTED', `Rejected payroll for ${record.userName || record.userId}: ${cleanReason}`, id, record.userId);
    return this.getPayrollById(companyId, id);
  }

  async holdPayrollRecord(companyId: string, actorId: string, id: string, hold: boolean, reason?: string): Promise<PayrollRecord> {
    const record = await this.getPayrollById(companyId, id);
    if (record.status === 'Paid') throw new BadRequestException('Paid payroll cannot be put on hold.');
    const now = new Date();
    const cleanReason = hold ? String(reason || 'Salary held by Admin/HR.').trim().slice(0, 255) : null;
    const nextStatus = hold ? 'On Hold' : 'Pending';
    await db.query(
      `UPDATE payroll_records SET isHeld = ?, holdReason = ?, heldBy = ?, heldAt = ?, status = ?, updatedAt = ? WHERE id = ? AND companyId = ?`,
      [hold ? 1 : 0, cleanReason, hold ? actorId : null, hold ? now : null, nextStatus, now, id, companyId],
    );
    await db.query(
      'INSERT INTO payroll_hold_logs (id, companyId, userId, structureId, payrollId, action, reason, actorId, createdAt) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), companyId, record.userId, id, hold ? 'Held' : 'Released', cleanReason, actorId, now],
    );
    await this.logAudit(
      companyId,
      actorId,
      hold ? 'PAYROLL_RECORD_HELD' : 'PAYROLL_RECORD_RELEASED',
      `${hold ? 'Held' : 'Released'} payroll for ${record.userName || record.userId}`,
      id,
      record.userId,
    );
    return this.getPayrollById(companyId, id);
  }

  async markPaid(
    companyId: string,
    actorId: string,
    id: string,
    payment?: { paymentMethod?: string; paymentReference?: string; paymentDate?: string; paymentNotes?: string },
  ): Promise<PayrollRecord> {
    const record = await this.getPayrollById(companyId, id);
    if (record.isHeld || record.status === 'On Hold') {
      throw new BadRequestException('Salary is on hold. Release the hold before marking as Paid.');
    }
    if (record.status === 'Rejected') {
      throw new BadRequestException('Rejected payroll cannot be marked as Paid.');
    }
    if (record.status === 'Paid') {
      throw new BadRequestException('Payroll is already marked as Paid. Duplicate payment is blocked.');
    }
    const now = new Date();
    const paidAt = payment?.paymentDate && /^\d{4}-\d{2}-\d{2}$/.test(payment.paymentDate)
      ? new Date(`${payment.paymentDate}T12:00:00Z`)
      : now;
    const paymentMethod = String(payment?.paymentMethod || 'Bank Transfer').trim().slice(0, 60);
    const paymentReference = payment?.paymentReference?.trim() ? payment.paymentReference.trim().slice(0, 120) : null;
    const paymentNotes = payment?.paymentNotes?.trim() ? payment.paymentNotes.trim().slice(0, 255) : null;

    await db.query(
      `UPDATE payroll_records
       SET status = 'Paid',
           approvedBy = COALESCE(approvedBy, ?),
           approvedAt = COALESCE(approvedAt, ?),
           paidBy = ?,
           paidAt = ?,
           paymentMethod = ?,
           paymentReference = ?,
           paymentNotes = ?,
           updatedAt = ?
       WHERE id = ? AND companyId = ?`,
      [actorId, now, actorId, paidAt, paymentMethod, paymentReference, paymentNotes, now, id, companyId],
    );
    await db.query(
      `INSERT INTO payroll_payment_logs
        (id, companyId, payrollId, userId, amount, paymentMethod, paymentReference, paymentDate, notes, actorId, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        companyId,
        id,
        record.userId,
        record.netSalary,
        paymentMethod,
        paymentReference,
        paidAt.toISOString().slice(0, 10),
        paymentNotes,
        actorId,
        now,
      ],
    );
    await this.logAudit(
      companyId,
      actorId,
      'PAYROLL_PAID',
      `Marked payroll Paid for ${record.userName || record.userId} via ${paymentMethod}${paymentReference ? ` (${paymentReference})` : ''}`,
      id,
      record.userId,
    );
    return this.getPayrollById(companyId, id);
  }

  async listPaymentHistory(companyId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT l.*,
              TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
              TRIM(CONCAT(IFNULL(a.firstName, ''), ' ', IFNULL(a.lastName, ''))) AS actorName
       FROM payroll_payment_logs l
       LEFT JOIN users u ON u.id = l.userId
       LEFT JOIN users a ON a.id = l.actorId
       WHERE l.companyId = ?
       ORDER BY l.createdAt DESC
       LIMIT 100`,
      [companyId],
    );
    return rows.map((row) => ({
      id: String(row.id),
      payrollId: String(row.payrollId),
      userId: String(row.userId),
      userName: row.userName ? String(row.userName).trim() : null,
      amount: num(row.amount),
      paymentMethod: String(row.paymentMethod),
      paymentReference: row.paymentReference ? String(row.paymentReference) : null,
      paymentDate: String(row.paymentDate || '').slice(0, 10),
      notes: row.notes ? String(row.notes) : null,
      actorName: row.actorName ? String(row.actorName).trim() : null,
      createdAt: toIso(row.createdAt) || new Date().toISOString(),
    }));
  }

  async getDashboardSummary(companyId: string, year: number, month: number): Promise<PayrollDashboardSummary> {
    const [empRow] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS totalEmployees FROM users WHERE companyId = ? AND deletedAt IS NULL AND status = 'Active' AND role IN (${PAYROLL_ROLES.map(() => '?').join(',')})`,
      [companyId, ...PAYROLL_ROLES],
    );
    const records = await this.listPayrolls(companyId, { year, month });
    let totalGrossSalary = 0;
    let totalNetSalary = 0;
    let totalPfDeduction = 0;
    let totalEmployerPf = 0;
    let totalAdvanceRecovery = 0;
    let totalPaidPayroll = 0;
    let pendingPayroll = 0;
    let heldPayroll = 0;
    let paidCount = 0;
    let pendingCount = 0;
    let approvedCount = 0;
    let rejectedCount = 0;
    let heldCount = 0;
    for (const r of records) {
      totalGrossSalary += r.grossSalary;
      totalNetSalary += r.netSalary;
      totalPfDeduction += r.employeePfAmount;
      totalEmployerPf += r.employerPfAmount;
      totalAdvanceRecovery += r.advanceSalaryDeduction;
      if (r.status === 'Paid') {
        totalPaidPayroll += r.netSalary;
        paidCount += 1;
      } else if (r.status === 'On Hold' || r.isHeld) {
        heldPayroll += r.netSalary;
        heldCount += 1;
      } else if (r.status === 'Rejected') {
        rejectedCount += 1;
      } else {
        pendingPayroll += r.netSalary;
        if (r.status === 'Approved') approvedCount += 1;
        else pendingCount += 1;
      }
    }
    return {
      year,
      month,
      totalEmployees: Number(empRow[0]?.totalEmployees || 0),
      totalMonthlyPayroll: round2(totalNetSalary),
      totalGrossSalary: round2(totalGrossSalary),
      totalNetSalary: round2(totalNetSalary),
      totalPfDeduction: round2(totalPfDeduction),
      totalEmployerPf: round2(totalEmployerPf),
      totalAdvanceRecovery: round2(totalAdvanceRecovery),
      totalPaidPayroll: round2(totalPaidPayroll),
      pendingPayroll: round2(pendingPayroll),
      heldPayroll: round2(heldPayroll),
      paidCount,
      pendingCount,
      approvedCount,
      rejectedCount,
      heldCount,
    };
  }

  async monthlyReport(companyId: string, year: number, month: number) {
    const [summary, records] = await Promise.all([
      this.getDashboardSummary(companyId, year, month),
      this.listPayrolls(companyId, { year, month }),
    ]);
    return { summary, records };
  }

  async yearlyReport(companyId: string, year: number) {
    const records = await this.listPayrolls(companyId, { year });
    const byMonth = new Map<
      number,
      {
        month: number;
        count: number;
        gross: number;
        net: number;
        employeePf: number;
        employerPf: number;
        advanceRecovery: number;
        paid: number;
        pending: number;
        held: number;
      }
    >();
    for (const r of records) {
      const m = byMonth.get(r.month) || {
        month: r.month,
        count: 0,
        gross: 0,
        net: 0,
        employeePf: 0,
        employerPf: 0,
        advanceRecovery: 0,
        paid: 0,
        pending: 0,
        held: 0,
      };
      m.count += 1;
      m.gross = round2(m.gross + r.grossSalary);
      m.net = round2(m.net + r.netSalary);
      m.employeePf = round2(m.employeePf + r.employeePfAmount);
      m.employerPf = round2(m.employerPf + r.employerPfAmount);
      m.advanceRecovery = round2(m.advanceRecovery + r.advanceSalaryDeduction);
      if (r.status === 'Paid') m.paid = round2(m.paid + r.netSalary);
      else if (r.status === 'On Hold' || r.isHeld) m.held = round2(m.held + r.netSalary);
      else m.pending = round2(m.pending + r.netSalary);
      byMonth.set(r.month, m);
    }
    return {
      year,
      months: Array.from(byMonth.values()).sort((a, b) => a.month - b.month),
      totalGross: round2(records.reduce((s, r) => s + r.grossSalary, 0)),
      totalNet: round2(records.reduce((s, r) => s + r.netSalary, 0)),
      totalEmployeePf: round2(records.reduce((s, r) => s + r.employeePfAmount, 0)),
      totalEmployerPf: round2(records.reduce((s, r) => s + r.employerPfAmount, 0)),
      totalAdvanceRecovery: round2(records.reduce((s, r) => s + r.advanceSalaryDeduction, 0)),
    };
  }

  async departmentReport(companyId: string, year: number, month: number) {
    const records = await this.listPayrolls(companyId, { year, month });
    const byDept = new Map<
      string,
      { departmentName: string; employees: number; grossSalary: number; totalDeductions: number; netSalary: number; employeePf: number; employerPf: number }
    >();
    for (const r of records) {
      const dept = r.departmentName || 'General';
      const item = byDept.get(dept) || {
        departmentName: dept,
        employees: 0,
        grossSalary: 0,
        totalDeductions: 0,
        netSalary: 0,
        employeePf: 0,
        employerPf: 0,
      };
      item.employees += 1;
      item.grossSalary = round2(item.grossSalary + r.grossSalary);
      item.totalDeductions = round2(item.totalDeductions + r.totalDeductions);
      item.netSalary = round2(item.netSalary + r.netSalary);
      item.employeePf = round2(item.employeePf + r.employeePfAmount);
      item.employerPf = round2(item.employerPf + r.employerPfAmount);
      byDept.set(dept, item);
    }
    return { year, month, departments: Array.from(byDept.values()) };
  }

  async pfReport(companyId: string, year: number, month: number) {
    const records = await this.listPayrolls(companyId, { year, month });
    const rows = records.filter((r) => r.pfApplicable || r.employeePfAmount > 0 || r.employerPfAmount > 0);
    return {
      year,
      month,
      totalEmployeePf: round2(rows.reduce((s, r) => s + r.employeePfAmount, 0)),
      totalEmployerPf: round2(rows.reduce((s, r) => s + r.employerPfAmount, 0)),
      items: rows.map((r) => ({
        userId: r.userId,
        userName: r.userName,
        departmentName: r.departmentName,
        pfWage: r.pfWage,
        employeePfRate: r.employeePfRate,
        employerPfRate: r.employerPfRate,
        employeePfAmount: r.employeePfAmount,
        employerPfAmount: r.employerPfAmount,
        status: r.status,
      })),
    };
  }

  async exportPayrollCsv(companyId: string, year: number, month: number): Promise<string> {
    const records = await this.listPayrolls(companyId, { year, month });
    const header = [
      'Employee Name',
      'Email',
      'Department',
      'Period',
      'Working Days',
      'Present Days',
      'Worked Hours',
      'Overtime Hours',
      'Paid Leaves',
      'Unpaid Leaves',
      'Monthly Salary',
      'Earned Basic',
      'HRA',
      'Allowances',
      'Overtime Pay',
      'Gross Salary',
      'Employee PF',
      'Employer PF',
      'Advance Recovery',
      'Professional Tax',
      'TDS',
      'Total Deductions',
      'Net Salary',
      'Status',
      'Payment Method',
      'Payment Reference',
    ].join(',');
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = records.map((r) =>
      [
        esc(r.userName),
        esc(r.userEmail),
        esc(r.departmentName),
        esc(r.payrollMonth),
        r.workingDays ?? r.workingDaysPerMonth,
        r.presentDays ?? 0,
        r.actualWorkingHours,
        r.overtimeHours,
        r.paidLeaveDays,
        r.unpaidLeaveDays,
        r.monthlySalary,
        r.earnedBasicSalary,
        r.hra,
        round2(r.da + r.otherAllowances + r.travelAllowance + r.medicalAllowance),
        r.overtimePay,
        r.grossSalary,
        r.employeePfAmount,
        r.employerPfAmount,
        r.advanceSalaryDeduction,
        r.professionalTax,
        r.tds,
        r.totalDeductions,
        r.netSalary,
        esc(r.status),
        esc(r.paymentMethod),
        esc(r.paymentReference),
      ].join(','),
    );
    return [header, ...lines].join('\n');
  }

  async bankStatus(companyId: string, userId: string) {
    const [[bankRows], [dateRows]] = await Promise.all([
      db.query<RowDataPacket[]>('SELECT * FROM user_banks WHERE userId = ? LIMIT 1', [userId]),
      db.query<RowDataPacket[]>("SELECT DATE_FORMAT(openDate, '%Y-%m-%d') AS salaryDate FROM payroll_bank_dates WHERE companyId = ? LIMIT 1", [companyId]),
    ]);
    return {
      bank: bankRows[0] || null,
      salaryDate: dateRows[0]?.salaryDate || null,
    };
  }

  async addBank(
    companyId: string,
    userId: string,
    input: { bankName: string; accountNumber: string; ifscCode: string; accountHolder: string },
  ) {
    const bankName = input.bankName.trim();
    const accountNumber = input.accountNumber.trim();
    const ifsc = input.ifscCode.trim().toUpperCase();
    const accountHolderName = input.accountHolder.trim();
    if (!bankName || !accountNumber || !ifsc || !accountHolderName) {
      throw new BadRequestException('All bank fields are required.');
    }
    const now = new Date();
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO user_banks (id, companyId, userId, bankName, accountHolderName, accountNumber, ifsc, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE bankName = VALUES(bankName), accountHolderName = VALUES(accountHolderName), accountNumber = VALUES(accountNumber), ifsc = VALUES(ifsc)`,
      [id, companyId, userId, bankName, accountHolderName, accountNumber, ifsc, now],
    );
    const [rows] = await db.query<RowDataPacket[]>('SELECT * FROM user_banks WHERE userId = ? LIMIT 1', [userId]);
    return rows[0];
  }

  private previousMonthOf(dateStr: string) {
    const [y, m] = dateStr.split('-').map(Number);
    return m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
  }

  private isReleaseDayToday(openDate: string, today: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(openDate) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return false;
    if (openDate === today) return true;
    if (today < openDate) return false;
    const [ty, tm, td] = today.split('-').map(Number);
    const targetDay = Number(openDate.slice(8, 10));
    const daysInMonth = new Date(ty, tm, 0).getDate();
    return td === Math.min(targetDay, daysInMonth);
  }

  async maybeAutoGeneratePreviousMonth(companyId: string, actorId: string, releaseDate: string): Promise<number> {
    const today = indiaToday();
    if (!this.isReleaseDayToday(releaseDate, today)) return 0;
    const { year, month } = this.previousMonthOf(today);
    const [existing] = await db.query<RowDataPacket[]>(
      'SELECT COUNT(*) AS cnt FROM payroll_records WHERE companyId = ? AND year = ? AND month = ?',
      [companyId, year, month],
    );
    if (Number(existing[0]?.cnt || 0) > 0) return 0;
    const res = await this.generatePayroll(companyId, actorId, year, month);
    return Number(res.generatedCount || 0);
  }

  async runScheduledAutoPayroll() {
    try {
      await this.ensureTable();
      const [rows] = await db.query<RowDataPacket[]>(
        "SELECT companyId, DATE_FORMAT(openDate, '%Y-%m-%d') AS openDate, setBy FROM payroll_bank_dates",
      );
      for (const row of rows) {
        try {
          await this.maybeAutoGeneratePreviousMonth(
            String(row.companyId),
            String(row.setBy || 'system-cron'),
            String(row.openDate || ''),
          );
        } catch (err) {
          console.warn('[PayrollService] Auto payroll generation skipped for company:', row.companyId, err);
        }
      }
    } catch (err) {
      console.warn('[PayrollService] Scheduled auto payroll failed:', err);
    }
  }

  async setBankDate(companyId: string, date: string, actorId: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('date must be YYYY-MM-DD.');
    await db.query(
      `INSERT INTO payroll_bank_dates (companyId, openDate, setBy, updatedAt)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE openDate = VALUES(openDate), setBy = VALUES(setBy), updatedAt = VALUES(updatedAt)`,
      [companyId, date, actorId, new Date()],
    );
    const autoGeneratedCount = await this.maybeAutoGeneratePreviousMonth(companyId, actorId, date).catch(() => 0);
    return { salaryDate: date, autoGeneratedCount };
  }
}
