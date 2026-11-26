import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import { indiaToday, isRealDate, monthBounds, weekdayIndex } from '../attendance/attendance.logic.js';
import { ACCESS_DENIED } from '../permission/permission.model.js';
import { BASE_MONTHLY_SALARY, PAYROLL_ROLES, type PayslipRecord, type PayslipStatus, type SalaryInput, type SalaryRecord } from './payroll.model.js';
import { buildPayslipPdf } from './payslip-pdf.js';

interface SalaryRow extends RowDataPacket {
  id: string;
  companyId: string;
  userId: string;
  userName: string | null;
  role: string | null;
  basicSalary: string | number;
  hra: string | number;
  allowances: string | number;
  bonus: string | number;
  deductions: string | number;
  monthlySalary: string | number;
  overtimePerHour: string | number;
  effectiveFrom: string;
  createdBy: string;
  createdAt: Date;
}

interface PayslipRow extends RowDataPacket {
  id: string;
  companyId: string;
  userId: string;
  userName: string | null;
  role: string | null;
  year: number;
  month: number;
  basicSalary: string | number;
  hra: string | number;
  allowances: string | number;
  bonus: string | number;
  deductions: string | number;
  monthlySalary: string | number;
  overtimePerHour: string | number;
  workingDays: string | number;
  presentDays: string | number;
  paidLeaveDays: string | number;
  unpaidLeaveDays: string | number;
  absentDays: string | number;
  weeklyOffDays: string | number;
  holidayDays: string | number;
  payableDays: string | number;
  overtimeMinutes: number;
  overtimePay: string | number;
  grossPay: string | number;
  deduction: string | number;
  netPay: string | number;
  status: PayslipStatus;
  generatedBy: string;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const SALARY_SELECT = `SELECT s.id, s.companyId, s.userId,
  TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName, u.role,
  s.basicSalary, s.hra, s.allowances, s.bonus, s.deductions, s.monthlySalary, s.overtimePerHour,
  DATE_FORMAT(s.effectiveFrom, '%Y-%m-%d') AS effectiveFrom,
  s.createdBy, s.createdAt
  FROM salary_structures s
  LEFT JOIN users u ON u.id = s.userId`;

const PAYSLIP_SELECT = `SELECT p.id, p.companyId, p.userId,
  TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName, u.role,
  p.year, p.month, p.basicSalary, p.hra, p.allowances, p.bonus, p.deductions, p.monthlySalary, p.overtimePerHour,
  p.workingDays, p.presentDays, p.paidLeaveDays,
  p.unpaidLeaveDays, p.absentDays, p.weeklyOffDays, p.holidayDays, p.payableDays, p.overtimeMinutes,
  p.overtimePay, p.grossPay, p.deduction, p.netPay, p.status, p.generatedBy, p.paidAt, p.createdAt, p.updatedAt
  FROM payslips p
  LEFT JOIN users u ON u.id = p.userId`;

const toSalary = (row: SalaryRow): SalaryRecord => {
  const structure = componentsOf(row);
  return {
    id: row.id,
    companyId: row.companyId,
    userId: row.userId,
    userName: row.userName?.trim() || null,
    role: row.role,
    ...structure,
    overtimePerHour: money(row.overtimePerHour),
    effectiveFrom: row.effectiveFrom,
    createdBy: row.createdBy,
    createdAt: new Date(row.createdAt).toISOString(),
  };
};

const toPayslip = (row: PayslipRow): PayslipRecord => ({
  id: row.id,
  companyId: row.companyId,
  userId: row.userId,
  userName: row.userName?.trim() || null,
  role: row.role,
  year: Number(row.year),
  month: Number(row.month),
  ...payslipAmounts(row),
  overtimePerHour: money(row.overtimePerHour),
  workingDays: money(row.workingDays),
  presentDays: money(row.presentDays),
  paidLeaveDays: money(row.paidLeaveDays),
  unpaidLeaveDays: money(row.unpaidLeaveDays),
  absentDays: money(row.absentDays),
  weeklyOffDays: money(row.weeklyOffDays),
  holidayDays: money(row.holidayDays),
  payableDays: money(row.payableDays),
  overtimeMinutes: Number(row.overtimeMinutes || 0),
  overtimePay: money(row.overtimePay),
  grossPay: money(row.grossPay),
  deduction: money(row.deduction),
  netPay: money(row.netPay),
  status: row.status,
  generatedBy: row.generatedBy,
  paidAt: row.paidAt ? new Date(row.paidAt).toISOString() : null,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

@Injectable()
export class PayrollService {
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS salary_structures (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        basicSalary DECIMAL(12,2) NOT NULL DEFAULT 0,
        hra DECIMAL(12,2) NOT NULL DEFAULT 0,
        allowances DECIMAL(12,2) NOT NULL DEFAULT 0,
        bonus DECIMAL(12,2) NOT NULL DEFAULT 0,
        deductions DECIMAL(12,2) NOT NULL DEFAULT 0,
        monthlySalary DECIMAL(12,2) NOT NULL,
        overtimePerHour DECIMAL(12,2) NOT NULL DEFAULT 0,
        effectiveFrom DATE NOT NULL,
        createdBy VARCHAR(36) NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_salary_user (companyId, userId, effectiveFrom)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS payslips (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        year SMALLINT NOT NULL,
        month TINYINT NOT NULL,
        basicSalary DECIMAL(12,2) NOT NULL DEFAULT 0,
        hra DECIMAL(12,2) NOT NULL DEFAULT 0,
        allowances DECIMAL(12,2) NOT NULL DEFAULT 0,
        bonus DECIMAL(12,2) NOT NULL DEFAULT 0,
        deductions DECIMAL(12,2) NOT NULL DEFAULT 0,
        monthlySalary DECIMAL(12,2) NOT NULL,
        overtimePerHour DECIMAL(12,2) NOT NULL,
        workingDays DECIMAL(6,2) NOT NULL,
        presentDays DECIMAL(6,2) NOT NULL,
        paidLeaveDays DECIMAL(6,2) NOT NULL,
        unpaidLeaveDays DECIMAL(6,2) NOT NULL,
        absentDays DECIMAL(6,2) NOT NULL,
        weeklyOffDays DECIMAL(6,2) NOT NULL,
        holidayDays DECIMAL(6,2) NOT NULL,
        payableDays DECIMAL(6,2) NOT NULL,
        overtimeMinutes INT NOT NULL,
        overtimePay DECIMAL(12,2) NOT NULL,
        grossPay DECIMAL(12,2) NOT NULL,
        deduction DECIMAL(12,2) NOT NULL,
        netPay DECIMAL(12,2) NOT NULL,
        status ENUM('Generated','Paid') NOT NULL,
        generatedBy VARCHAR(36) NOT NULL,
        paidAt DATETIME NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_payslip_month (companyId, userId, year, month)
      )
    `);
    await addMoneyColumns('salary_structures');
    await addMoneyColumns('payslips');
    await db.query(
      `UPDATE salary_structures
       SET basicSalary = monthlySalary
       WHERE basicSalary = 0 AND hra = 0 AND allowances = 0 AND bonus = 0`,
    );
    await db.query(
      `UPDATE payslips
       SET basicSalary = monthlySalary
       WHERE basicSalary = 0 AND hra = 0 AND allowances = 0 AND bonus = 0 AND deductions = 0`,
    );
    await this.ensureDemo();
    await this.ensureBaseSalaries();
    await db.query(`
      CREATE TABLE IF NOT EXISTS payroll_bank_dates (
        companyId VARCHAR(36) NOT NULL,
        openDate DATE NOT NULL,
        setBy VARCHAR(36) NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (companyId)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS user_banks (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        bankName VARCHAR(120) NOT NULL,
        accountHolderName VARCHAR(120) NOT NULL,
        accountNumber VARCHAR(30) NOT NULL,
        ifsc VARCHAR(20) NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_user_bank (companyId, userId)
      )
    `);
    await this.ensureDemoBanks();
  }

  async ensureBaseSalary(companyId: string, userId: string, createdBy: string) {
    const [people] = await db.query<RowDataPacket[]>('SELECT id, role, companyId FROM users WHERE id = ? LIMIT 1', [userId]);
    const person = people[0];
    if (!person || person.companyId !== companyId) throw new NotFoundException('Employee not found.');
    if (!(PAYROLL_ROLES as readonly string[]).includes(String(person.role))) throw new ForbiddenException(ACCESS_DENIED);
    const [existing] = await db.query<RowDataPacket[]>(
      'SELECT id FROM salary_structures WHERE companyId = ? AND userId = ? ORDER BY effectiveFrom DESC, createdAt DESC LIMIT 1',
      [companyId, userId],
    );
    if (existing[0]) return this.salary(companyId, String(existing[0].id));
    return this.insertSalary(companyId, userId, {
      basicSalary: BASE_MONTHLY_SALARY,
      hra: 0,
      allowances: 0,
      bonus: 0,
      deductions: 0,
      monthlySalary: BASE_MONTHLY_SALARY,
      overtimePerHour: 0,
      effectiveFrom: indiaToday(),
      createdBy,
    });
  }

  async createSalary(companyId: string, userId: string, actorRole: string, input: SalaryInput) {
    const person = await this.person(companyId, userId);
    assertSalaryWriter(actorRole, String(person.role));
    return this.insertSalary(companyId, userId, input);
  }

  async saveSalary(companyId: string, userId: string, actorRole: string, input: SalaryInput) {
    const person = await this.staff(companyId, userId);
    assertSalaryWriter(actorRole, String(person.role));
    return this.insertSalary(companyId, userId, input);
  }

  async salaryHistory(companyId: string, userId: string, actorRole: string) {
    const person = await this.staff(companyId, userId);
    assertSalaryWriter(actorRole, String(person.role));
    const [rows] = await db.query<SalaryRow[]>(`${SALARY_SELECT} WHERE s.companyId = ? AND s.userId = ? ORDER BY s.effectiveFrom DESC, s.createdAt DESC`, [
      companyId,
      userId,
    ]);
    const history = rows.map(toSalary);
    return { current: history.find((row) => row.effectiveFrom <= indiaToday()) || history[0] || null, history };
  }

  async setBankDate(companyId: string, openDate: string, setBy: string) {
    if (!isRealDate(openDate)) throw new BadRequestException('date must be YYYY-MM-DD.');
    await db.query(
      `INSERT INTO payroll_bank_dates (companyId, openDate, setBy, updatedAt)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE openDate = VALUES(openDate), setBy = VALUES(setBy), updatedAt = VALUES(updatedAt)`,
      [companyId, openDate, setBy, new Date()],
    );
    return this.bankStatus(companyId, setBy);
  }

  async bankStatus(companyId: string, userId: string) {
    const bank = await this.userBank(companyId, userId);
    const window = await this.salaryWindow(companyId);
    return { date: window.date, open: true, released: window.released, salaryYear: window.year, salaryMonth: window.month, bank };
  }

  async addBank(companyId: string, userId: string, input: { bankName: string; accountHolderName: string; accountNumber: string; ifsc: string }) {
    const bankName = input.bankName.trim();
    const accountHolderName = input.accountHolderName.trim();
    const accountNumber = input.accountNumber.trim();
    const ifsc = input.ifsc.trim().toUpperCase();
    if (bankName.length < 2) throw new BadRequestException('bankName is required.');
    if (accountHolderName.length < 2) throw new BadRequestException('accountHolderName is required.');
    if (!/^\d{6,20}$/.test(accountNumber)) throw new BadRequestException('accountNumber must be 6 to 20 digits.');
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) throw new BadRequestException('ifsc is not valid.');
    const existing = await this.userBank(companyId, userId);
    if (existing) throw new BadRequestException('Bank details can be added only once.');
    try {
      await db.query(
        `INSERT INTO user_banks (id, companyId, userId, bankName, accountHolderName, accountNumber, ifsc, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), companyId, userId, bankName, accountHolderName, accountNumber, ifsc, new Date()],
      );
    } catch (error: any) {
      if (error?.code === 'ER_DUP_ENTRY') throw new BadRequestException('Bank details can be added only once.');
      throw error;
    }
    return this.userBank(companyId, userId);
  }

  private async userBank(companyId: string, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT bankName, accountHolderName, accountNumber, ifsc, createdAt
       FROM user_banks WHERE companyId = ? AND userId = ? LIMIT 1`,
      [companyId, userId],
    );
    if (!rows[0]) return null;
    return {
      bankName: String(rows[0].bankName),
      accountHolderName: String(rows[0].accountHolderName),
      accountNumber: String(rows[0].accountNumber),
      ifsc: String(rows[0].ifsc),
      createdAt: new Date(rows[0].createdAt).toISOString(),
    };
  }

  async listSalaries(companyId: string, roles: string[]) {
    const [rows] = await db.query<SalaryRow[]>(
      `${SALARY_SELECT}
       JOIN (
         SELECT userId, MAX(effectiveFrom) AS effectiveFrom
         FROM salary_structures
         WHERE companyId = ? AND effectiveFrom <= ?
         GROUP BY userId
       ) current ON current.userId = s.userId AND current.effectiveFrom = s.effectiveFrom
       WHERE s.companyId = ? AND u.role IN (${roles.map(() => '?').join(',')})
       ORDER BY userName`,
      [companyId, indiaToday(), companyId, ...roles],
    );
    return { data: rows.map(toSalary) };
  }

  async run(companyId: string, year: number, month: number, generatedBy: string, roles: string[]) {
    const today = indiaToday();
    const bounds = monthBounds(year, month);
    if (bounds.start > today) throw new BadRequestException('Payroll cannot be generated for a future month.');
    const staff = await this.staffList(companyId, roles);
    const settings = await this.shift(companyId);
    const holidays = await this.holidays(companyId, bounds.start, bounds.end);
    const attendance = await this.attendance(companyId, bounds.start, bounds.end);
    const leaves = await this.leaves(companyId, bounds.start, bounds.end);
    const generated = [];
    const skippedPaid = [];
    const missingSalary = [];
    for (const person of staff) {
      const salary = await this.currentSalary(companyId, person.id, bounds.end);
      if (!salary) {
        missingSalary.push({ userId: person.id, userName: person.name });
        continue;
      }
      const existing = await this.payslipFor(companyId, person.id, year, month);
      if (existing?.status === 'Paid') {
        skippedPaid.push(existing);
        continue;
      }
      const counted = countMonth({
        year,
        month,
        today,
        weeklyOffs: settings,
        holidays,
        attendance: attendance.get(person.id) || new Map(),
        leaves: leaves.get(person.id) || new Map(),
      });
      const amounts = structurePay(salary, counted.workingDays, counted.payableDays, counted.overtimeMinutes);
      const now = new Date();
      const id = existing?.id || crypto.randomUUID();
      const snapshot = [
        salary.monthlySalary,
        salary.overtimePerHour,
        salary.basicSalary,
        salary.hra,
        salary.allowances,
        salary.bonus,
        salary.deductions,
        counted.workingDays,
        counted.presentDays,
        counted.paidLeaveDays,
        counted.unpaidLeaveDays,
        counted.absentDays,
        counted.weeklyOffDays,
        counted.holidayDays,
        counted.payableDays,
        counted.overtimeMinutes,
        amounts.overtimePay,
        salary.monthlySalary,
        amounts.deduction,
        amounts.netPay,
      ];
      if (existing) {
        await db.query(
          `UPDATE payslips SET monthlySalary = ?, overtimePerHour = ?, basicSalary = ?, hra = ?, allowances = ?, bonus = ?, deductions = ?,
            workingDays = ?, presentDays = ?, paidLeaveDays = ?, unpaidLeaveDays = ?, absentDays = ?, weeklyOffDays = ?, holidayDays = ?,
            payableDays = ?, overtimeMinutes = ?, overtimePay = ?, grossPay = ?, deduction = ?, netPay = ?,
            status = 'Generated', generatedBy = ?, paidAt = NULL, updatedAt = ?
           WHERE id = ?`,
          [...snapshot, generatedBy, now, id],
        );
      } else {
        await db.query(
          `INSERT INTO payslips
            (id, companyId, userId, year, month, monthlySalary, overtimePerHour, basicSalary, hra, allowances, bonus, deductions,
             workingDays, presentDays, paidLeaveDays, unpaidLeaveDays, absentDays, weeklyOffDays, holidayDays, payableDays,
             overtimeMinutes, overtimePay, grossPay, deduction, netPay, status, generatedBy, paidAt, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Generated', ?, NULL, ?, ?)`,
          [id, companyId, person.id, year, month, ...snapshot, generatedBy, now, now],
        );
      }
      generated.push(await this.payslip(companyId, id));
    }
    return { year, month, generated, skippedPaid, missingSalary };
  }

  async listPayslips(companyId: string, filter: { year?: number; month?: number; userId?: string; releasedOnly?: boolean }) {
    let year = filter.year;
    let month = filter.month;
    let releaseDate: string | null = null;
    let released = true;
    if (filter.releasedOnly) {
      const window = await this.salaryWindow(companyId);
      releaseDate = window.date;
      released = window.released;
      if (!window.released) return { data: [], date: window.date, released: false, year: window.year, month: window.month };
      year = window.year;
      month = window.month;
    }
    const where = ['p.companyId = ?'];
    const params: Array<string | number> = [companyId];
    if (filter.userId) {
      where.push('p.userId = ?');
      params.push(filter.userId);
    }
    if (year) {
      where.push('p.year = ?');
      params.push(year);
    }
    if (month) {
      where.push('p.month = ?');
      params.push(month);
    }
    const [rows] = await db.query<PayslipRow[]>(`${PAYSLIP_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.year DESC, p.month DESC, userName`, params);
    return { data: rows.map(toPayslip), date: releaseDate, released };
  }

  async salaryWindow(companyId: string) {
    const [dates] = await db.query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(openDate, '%Y-%m-%d') AS openDate FROM payroll_bank_dates WHERE companyId = ? LIMIT 1`,
      [companyId],
    );
    const date = dates[0]?.openDate ? String(dates[0].openDate).slice(0, 10) : null;
    if (!date) return { date: null, released: false, year: 0, month: 0 };
    const [yearText, monthText] = date.split('-');
    let year = Number(yearText);
    let month = Number(monthText) - 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
    return { date, released: indiaToday() >= date, year, month };
  }

  async getPayslip(companyId: string, id: string) {
    return this.payslip(companyId, id);
  }

  async payslipPdf(companyId: string, id: string) {
    const payslip = await this.payslip(companyId, id);
    const profile = await this.payslipProfile(companyId, payslip.userId, payslip.generatedBy);
    const bytes = await buildPayslipPdf(payslip, profile);
    const name = profile.employeeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'employee';
    return { filename: `salary-slip-${name}-${payslip.year}-${String(payslip.month).padStart(2, '0')}.pdf`, bytes };
  }

  private async payslipProfile(companyId: string, userId: string, generatedBy: string) {
    const sql = `SELECT c.name AS companyName, c.address, c.city, c.state,
        TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS employeeName,
        u.role, DATE_FORMAT(u.createdAt, '%Y-%m-%d') AS joiningDate,
        d.name AS departmentName,
        b.bankName, b.accountNumber, b.ifsc,
        TRIM(CONCAT(IFNULL(g.firstName, ''), ' ', IFNULL(g.lastName, ''))) AS signerName,
        g.role AS signerRole
      FROM users u
      JOIN companies c ON c.id = u.companyId
      LEFT JOIN departments d ON d.id = u.departmentId AND d.companyId = u.companyId
      LEFT JOIN user_banks b ON b.companyId = u.companyId AND b.userId = u.id
      LEFT JOIN users g ON g.id = ?
      WHERE u.id = ? AND u.companyId = ?
      LIMIT 1`;
    let row: RowDataPacket | undefined;
    try {
      const [rows] = await db.query<RowDataPacket[]>(sql, [generatedBy, userId, companyId]);
      row = rows[0];
    } catch (error: any) {
      if (error?.code !== 'ER_BAD_FIELD_ERROR') throw error;
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT c.name AS companyName, c.address, c.city, c.state,
          TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS employeeName,
          u.role, DATE_FORMAT(u.createdAt, '%Y-%m-%d') AS joiningDate,
          b.bankName, b.accountNumber, b.ifsc,
          TRIM(CONCAT(IFNULL(g.firstName, ''), ' ', IFNULL(g.lastName, ''))) AS signerName,
          g.role AS signerRole
        FROM users u
        JOIN companies c ON c.id = u.companyId
        LEFT JOIN user_banks b ON b.companyId = u.companyId AND b.userId = u.id
        LEFT JOIN users g ON g.id = ?
        WHERE u.id = ? AND u.companyId = ?
        LIMIT 1`,
        [generatedBy, userId, companyId],
      );
      row = rows[0];
    }
    if (!row) throw new NotFoundException('Payslip not found.');
    const address = [row.address, row.city, row.state].map((part) => String(part || '').trim()).filter(Boolean).join(', ');
    return {
      companyName: String(row.companyName || 'Company'),
      address: address || 'Address not set',
      employeeName: String(row.employeeName || '').trim() || 'Employee',
      employeeId: `EMP-${userId.slice(0, 6).toUpperCase()}`,
      designation: String(row.role || 'Employee'),
      department: String(row.departmentName || 'Not assigned'),
      joiningDate: String(row.joiningDate || '').slice(0, 10) || 'Not set',
      bankName: String(row.bankName || 'Not added'),
      accountNumber: String(row.accountNumber || 'Not added'),
      ifsc: String(row.ifsc || 'Not added'),
      signerName: String(row.signerName || '').trim() || 'Authorized signatory',
      signerRole: String(row.signerRole || 'HR'),
    };
  }

  async markPaid(companyId: string, id: string, actorRole: string) {
    const current = await this.payslip(companyId, id);
    if (actorRole === 'HR' && current.role !== 'EMPLOYEE') throw new ForbiddenException(ACCESS_DENIED);
    if (current.status === 'Paid') throw new BadRequestException('This payslip is already paid.');
    await db.query(`UPDATE payslips SET status = 'Paid', paidAt = ?, updatedAt = ? WHERE id = ? AND companyId = ?`, [
      new Date(),
      new Date(),
      id,
      companyId,
    ]);
    return this.payslip(companyId, id);
  }

  private async insertSalary(companyId: string, userId: string, input: SalaryInput) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO salary_structures
        (id, companyId, userId, basicSalary, hra, allowances, bonus, deductions, monthlySalary, overtimePerHour, effectiveFrom, createdBy, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        companyId,
        userId,
        input.basicSalary,
        input.hra,
        input.allowances,
        input.bonus,
        input.deductions,
        input.monthlySalary,
        input.overtimePerHour,
        input.effectiveFrom,
        input.createdBy,
        new Date(),
      ],
    );
    return this.salary(companyId, id);
  }

  private async person(companyId: string, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>('SELECT id, role, companyId, status FROM users WHERE id = ? LIMIT 1', [userId]);
    const user = rows[0];
    if (!user || user.companyId !== companyId) throw new NotFoundException('Employee not found.');
    if (!(PAYROLL_ROLES as readonly string[]).includes(String(user.role))) throw new ForbiddenException(ACCESS_DENIED);
    return user;
  }

  private async staff(companyId: string, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>('SELECT id, role, companyId, status FROM users WHERE id = ? LIMIT 1', [userId]);
    const user = rows[0];
    if (!user || user.companyId !== companyId) throw new NotFoundException('Employee not found.');
    if (!(PAYROLL_ROLES as readonly string[]).includes(String(user.role)) || user.status !== 'Active') throw new ForbiddenException(ACCESS_DENIED);
    return user;
  }

  private async staffList(companyId: string, roles: string[]) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, TRIM(CONCAT(IFNULL(firstName, ''), ' ', IFNULL(lastName, ''))) AS name
       FROM users
       WHERE companyId = ? AND status = 'Active' AND role IN (${roles.map(() => '?').join(',')})
       ORDER BY firstName, lastName`,
      [companyId, ...roles],
    );
    return rows.map((row) => ({ id: String(row.id), name: String(row.name || '').trim() }));
  }

  private async currentSalary(companyId: string, userId: string, onDate: string) {
    const [rows] = await db.query<SalaryRow[]>(
      `${SALARY_SELECT} WHERE s.companyId = ? AND s.userId = ? AND s.effectiveFrom <= ? ORDER BY s.effectiveFrom DESC, s.createdAt DESC LIMIT 1`,
      [companyId, userId, onDate],
    );
    return rows[0] ? toSalary(rows[0]) : null;
  }

  private async salary(companyId: string, id: string) {
    const [rows] = await db.query<SalaryRow[]>(`${SALARY_SELECT} WHERE s.id = ? AND s.companyId = ? LIMIT 1`, [id, companyId]);
    if (!rows[0]) throw new NotFoundException('Salary not found.');
    return toSalary(rows[0]);
  }

  private async payslip(companyId: string, id: string) {
    const [rows] = await db.query<PayslipRow[]>(`${PAYSLIP_SELECT} WHERE p.id = ? AND p.companyId = ? LIMIT 1`, [id, companyId]);
    if (!rows[0]) throw new NotFoundException('Payslip not found.');
    return toPayslip(rows[0]);
  }

  private async payslipFor(companyId: string, userId: string, year: number, month: number) {
    const [rows] = await db.query<PayslipRow[]>(
      `${PAYSLIP_SELECT} WHERE p.companyId = ? AND p.userId = ? AND p.year = ? AND p.month = ? LIMIT 1`,
      [companyId, userId, year, month],
    );
    return rows[0] ? toPayslip(rows[0]) : null;
  }

  private async shift(companyId: string) {
    const [rows] = await db.query<RowDataPacket[]>('SELECT weeklyOffs FROM attendance_settings WHERE companyId = ? LIMIT 1', [companyId]);
    const text = rows[0] ? String(rows[0].weeklyOffs) : '0';
    return text.split(',').map(Number).filter((day) => day >= 0 && day <= 6);
  }

  private async holidays(companyId: string, start: string, end: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(holidayDate, '%Y-%m-%d') AS holidayDate FROM holidays WHERE companyId = ? AND holidayDate BETWEEN ? AND ?`,
      [companyId, start, end],
    );
    return new Set(rows.map((row) => String(row.holidayDate)));
  }

  private async attendance(companyId: string, start: string, end: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT userId, DATE_FORMAT(workDate, '%Y-%m-%d') AS workDate, status, overtimeMinutes
       FROM attendance WHERE companyId = ? AND workDate BETWEEN ? AND ?`,
      [companyId, start, end],
    );
    const grouped = new Map<string, Map<string, { status: string; overtimeMinutes: number }>>();
    for (const row of rows) {
      const days = grouped.get(String(row.userId)) || new Map();
      days.set(String(row.workDate), { status: String(row.status), overtimeMinutes: Number(row.overtimeMinutes || 0) });
      grouped.set(String(row.userId), days);
    }
    return grouped;
  }

  private async leaves(companyId: string, start: string, end: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT l.userId, l.leaveType, DATE_FORMAT(d.workDate, '%Y-%m-%d') AS workDate, d.dayPortion AS \`portion\`
       FROM leave_days d
       JOIN leave_requests l ON l.id = d.leaveId
       WHERE l.companyId = ? AND l.status = 'Approved' AND d.workDate BETWEEN ? AND ?`,
      [companyId, start, end],
    );
    const grouped = new Map<string, Map<string, Array<{ leaveType: string; portion: string }>>>();
    for (const row of rows) {
      const days = grouped.get(String(row.userId)) || new Map();
      const list = days.get(String(row.workDate)) || [];
      list.push({ leaveType: String(row.leaveType || ''), portion: String(row.portion) });
      days.set(String(row.workDate), list);
      grouped.set(String(row.userId), days);
    }
    return grouped;
  }

  private async ensureDemoBanks() {
    const companyId = '8070af7e-f010-4f90-85b9-f42040b28f1b';
    const samples = [
      { userId: 'd8f3da12-6745-4752-bf0b-db7911bef20c', bankName: 'HDFC Bank', accountHolderName: 'Ravi Shah', accountNumber: '401234567890', ifsc: 'HDFC0000456' },
      { userId: '8cf93d57-8bb1-404f-bc5c-4414cf25ef41', bankName: 'State Bank of India', accountHolderName: 'QA TEST', accountNumber: '301234567890', ifsc: 'SBIN0001234' },
      { userId: '604e48c7-e70e-476a-b9b6-2bff39200d12', bankName: 'HDFC Bank', accountHolderName: 'jk patel', accountNumber: '501234567890', ifsc: 'HDFC0001234' },
    ];
    for (const sample of samples) {
      const [people] = await db.query<RowDataPacket[]>(
        `SELECT id FROM users WHERE id = ? AND companyId = ? AND status = 'Active' AND role IN ('HR', 'MANAGER', 'EMPLOYEE') LIMIT 1`,
        [sample.userId, companyId],
      );
      if (!people[0]) continue;
      const [existing] = await db.query<RowDataPacket[]>('SELECT id FROM user_banks WHERE companyId = ? AND userId = ? LIMIT 1', [companyId, sample.userId]);
      if (existing[0]) continue;
      await db.query(
        `INSERT INTO user_banks (id, companyId, userId, bankName, accountHolderName, accountNumber, ifsc, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), companyId, sample.userId, sample.bankName, sample.accountHolderName, sample.accountNumber, sample.ifsc, new Date()],
      );
    }
  }

  private async ensureDemo() {
    const companyId = '92744968-6ab2-4dd7-a807-2961fe054790';
    const userId = '868a68ba-bf21-46fb-952e-b04283fd0e8c';
    const [users] = await db.query<RowDataPacket[]>(
      `SELECT id FROM users WHERE id = ? AND companyId = ? AND role = 'EMPLOYEE' AND status = 'Active' LIMIT 1`,
      [userId, companyId],
    );
    if (!users[0]) return;
    const [existing] = await db.query<RowDataPacket[]>('SELECT id FROM salary_structures WHERE companyId = ? AND userId = ? LIMIT 1', [companyId, userId]);
    if (existing[0]) return;
    await this.ensureBaseSalary(companyId, userId, userId);
  }

  private async ensureBaseSalaries() {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT u.id, u.companyId
       FROM users u
       WHERE u.companyId IS NOT NULL AND u.role IN (${PAYROLL_ROLES.map(() => '?').join(',')})
         AND NOT EXISTS (SELECT 1 FROM salary_structures s WHERE s.companyId = u.companyId AND s.userId = u.id)`,
      [...PAYROLL_ROLES],
    );
    for (const row of rows) await this.ensureBaseSalary(String(row.companyId), String(row.id), String(row.id));
  }
}

export function assertSalaryWriter(actorRole: string, targetRole: string) {
  if ((targetRole === 'HR' || targetRole === 'MANAGER') && actorRole !== 'ADMIN') throw new ForbiddenException(ACCESS_DENIED);
}

function countMonth(input: {
  year: number;
  month: number;
  today: string;
  weeklyOffs: number[];
  holidays: Set<string>;
  attendance: Map<string, { status: string; overtimeMinutes: number }>;
  leaves: Map<string, Array<{ leaveType: string; portion: string }>>;
}) {
  const bounds = monthBounds(input.year, input.month);
  const totals = {
    workingDays: 0,
    presentDays: 0,
    paidLeaveDays: 0,
    unpaidLeaveDays: 0,
    absentDays: 0,
    weeklyOffDays: 0,
    holidayDays: 0,
    payableDays: 0,
    overtimeMinutes: 0,
  };
  for (const day of input.attendance.values()) totals.overtimeMinutes += day.overtimeMinutes;
  for (let day = 1; day <= bounds.days; day += 1) {
    const date = `${bounds.start.slice(0, 8)}${String(day).padStart(2, '0')}`;
    if (input.holidays.has(date)) {
      totals.holidayDays += 1;
      continue;
    }
    if (input.weeklyOffs.includes(weekdayIndex(date))) {
      totals.weeklyOffDays += 1;
      continue;
    }
    totals.workingDays += 1;
    if (date > input.today) continue;
    const leave = splitLeave(input.leaves.get(date) || []);
    const present = Math.min(presentValue(input.attendance.get(date)?.status), Math.max(0, 1 - leave.paid - leave.unpaid));
    const absent = Math.max(0, 1 - present - leave.paid - leave.unpaid);
    totals.presentDays += present;
    totals.paidLeaveDays += leave.paid;
    totals.unpaidLeaveDays += leave.unpaid;
    totals.absentDays += absent;
    totals.payableDays += present + leave.paid;
  }
  return {
    ...totals,
    workingDays: money(totals.workingDays),
    presentDays: money(totals.presentDays),
    paidLeaveDays: money(totals.paidLeaveDays),
    unpaidLeaveDays: money(totals.unpaidLeaveDays),
    absentDays: money(totals.absentDays),
    weeklyOffDays: money(totals.weeklyOffDays),
    holidayDays: money(totals.holidayDays),
    payableDays: money(totals.payableDays),
  };
}

function splitLeave(rows: Array<{ leaveType: string; portion: string }>) {
  let paid = 0;
  let unpaid = 0;
  for (const row of rows) {
    const value = row.portion === 'Full Day' ? 1 : 0.5;
    if (row.leaveType.trim().toLowerCase() === 'unpaid') unpaid += value;
    else paid += value;
  }
  const covered = paid + unpaid;
  if (covered > 1) {
    const scale = 1 / covered;
    paid *= scale;
    unpaid *= scale;
  }
  return { paid, unpaid };
}

function presentValue(status: string | undefined) {
  if (status === 'Present' || status === 'Late' || status === 'Early Leave' || status === 'Work From Home') return 1;
  if (status === 'Half Day') return 0.5;
  return 0;
}

function money(value: string | number) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function componentsOf(row: { basicSalary?: string | number; hra?: string | number; allowances?: string | number; bonus?: string | number; deductions?: string | number; monthlySalary: string | number }) {
  const basicSalary = money(row.basicSalary || 0);
  const hra = money(row.hra || 0);
  const allowances = money(row.allowances || 0);
  const bonus = money(row.bonus || 0);
  const deductions = money(row.deductions || 0);
  const stored = money(row.monthlySalary);
  const sum = money(basicSalary + hra + allowances + bonus);
  const gross = sum === 0 ? stored : sum;
  return {
    basicSalary: sum === 0 ? stored : basicSalary,
    hra,
    allowances,
    bonus,
    deductions,
    monthlySalary: gross,
    netSalary: money(gross - deductions),
  };
}

function structurePay(salary: { basicSalary: number; hra: number; allowances: number; bonus: number; deductions: number; monthlySalary: number; overtimePerHour: number }, workingDays: number, payableDays: number, overtimeMinutes: number) {
  const fullMonth = workingDays > 0 && payableDays === workingDays;
  const ratio = workingDays > 0 ? payableDays / workingDays : 0;
  const earnedBasic = fullMonth ? salary.basicSalary : money(salary.basicSalary * ratio);
  const earnedHra = fullMonth ? salary.hra : money(salary.hra * ratio);
  const earnedAllowances = fullMonth ? salary.allowances : money(salary.allowances * ratio);
  const earnedBonus = fullMonth ? salary.bonus : money(salary.bonus * ratio);
  const earnedGross = money(earnedBasic + earnedHra + earnedAllowances + earnedBonus);
  const appliedDeductions = fullMonth ? salary.deductions : money(salary.deductions * ratio);
  const attendanceDeduction = money(Math.max(0, salary.monthlySalary - earnedGross));
  const overtimePay = money((overtimeMinutes / 60) * salary.overtimePerHour);
  return {
    earnedBasic,
    earnedHra,
    earnedAllowances,
    earnedBonus,
    appliedDeductions,
    attendanceDeduction,
    deduction: money(attendanceDeduction + appliedDeductions),
    overtimePay,
    netPay: money(Math.max(0, earnedGross - appliedDeductions) + overtimePay),
  };
}

function payslipAmounts(row: PayslipRow) {
  const structure = componentsOf(row);
  const earned = structurePay(
    { ...structure, overtimePerHour: money(row.overtimePerHour) },
    money(row.workingDays),
    money(row.payableDays),
    Number(row.overtimeMinutes || 0),
  );
  return { ...structure, ...earned };
}

async function addMoneyColumns(table: 'salary_structures' | 'payslips') {
  const columns = [
    'basicSalary DECIMAL(12,2) NOT NULL DEFAULT 0',
    'hra DECIMAL(12,2) NOT NULL DEFAULT 0',
    'allowances DECIMAL(12,2) NOT NULL DEFAULT 0',
    'bonus DECIMAL(12,2) NOT NULL DEFAULT 0',
    'deductions DECIMAL(12,2) NOT NULL DEFAULT 0',
  ];
  for (const column of columns) {
    try {
      await db.query(`ALTER TABLE ${table} ADD COLUMN ${column}`);
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
  }
}

export function readSalaryFromBody(body: Record<string, unknown>, createdBy: string, required = true): SalaryInput | null {
  const source = salarySource(body);
  if (!source) return null;
  const basicSalary = readMoney(source.basicSalary, 'basicSalary', false);
  const hra = readMoney(source.hra, 'hra', false);
  const allowances = readMoney(source.allowances, 'allowances', false);
  const bonus = readMoney(source.bonus, 'bonus', false);
  const deductions = readMoney(source.deductions, 'deductions', false);
  const overtimePerHour = readMoney(source.overtimePerHour, 'overtimePerHour', false);
  const components = money(basicSalary + hra + allowances + bonus);
  const monthlySalary = components > 0 ? components : readMoney(source.monthlySalary, 'monthlySalary', false);
  if (monthlySalary <= 0) {
    if (!required) return null;
    throw new BadRequestException('basicSalary is required.');
  }
  if (deductions > monthlySalary) throw new BadRequestException('deductions cannot be more than basicSalary + hra + allowances + bonus.');
  const onlyMonthly = basicSalary === 0 && hra === 0 && allowances === 0 && bonus === 0;
  return {
    basicSalary: onlyMonthly ? monthlySalary : basicSalary,
    hra,
    allowances,
    bonus,
    deductions,
    monthlySalary,
    overtimePerHour,
    effectiveFrom: readEffectiveFrom(source.effectiveFrom),
    createdBy,
  };
}

function salarySource(body: Record<string, unknown>) {
  const nested = body.salary;
  if (typeof nested === 'string' && nested.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(nested) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new BadRequestException('salary must be an object.');
      return parsed as Record<string, unknown>;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('salary must be an object.');
    }
  }
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) return nested as Record<string, unknown>;
  const keys = ['basicSalary', 'hra', 'allowances', 'bonus', 'deductions', 'monthlySalary'];
  if (keys.some((key) => body[key] != null && body[key] !== '')) return body;
  return null;
}

function readMoney(value: unknown, field: string, required: boolean) {
  if (value == null || value === '') {
    if (required) throw new BadRequestException(`${field} is required.`);
    return 0;
  }
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 100000000) {
    throw new BadRequestException(`${field} must be a number from 0 to 100000000.`);
  }
  if (required && amount <= 0) throw new BadRequestException(`${field} must be greater than 0.`);
  return money(amount);
}

function readEffectiveFrom(value: unknown) {
  const text = value == null || value === '' ? indiaToday() : String(value).trim();
  if (!isRealDate(text)) throw new BadRequestException('effectiveFrom must be YYYY-MM-DD.');
  return text;
}
