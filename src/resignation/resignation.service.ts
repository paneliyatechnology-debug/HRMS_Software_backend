import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';

interface ResignationRow extends RowDataPacket {
  id: string;
  companyId: string;
  userId: string;
  reason: string;
  noticePeriodDays: number;
  noticeAssigned: number;
  resignationDate: Date | string;
  lastWorkingDay: Date | string;
  status: string;
  departmentClearance: number;
  assetReturned: number;
  financeSettlement: number;
  exitInterviewCompleted: number;
  approvedName: string | null;
  approvedAt: Date | null;
  firstName: string;
  lastName: string;
  role: string;
  departmentName: string | null;
}

@Injectable()
export class ResignationService {
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS resignations (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        reason VARCHAR(1000) NOT NULL,
        noticePeriodDays INT NOT NULL,
        resignationDate DATE NOT NULL,
        lastWorkingDay DATE NOT NULL,
        status VARCHAR(20) NOT NULL,
        departmentClearance TINYINT NOT NULL DEFAULT 0,
        assetReturned TINYINT NOT NULL DEFAULT 0,
        financeSettlement TINYINT NOT NULL DEFAULT 0,
        exitInterviewCompleted TINYINT NOT NULL DEFAULT 0,
        approvedName VARCHAR(160) NULL,
        approvedAt DATETIME(3) NULL,
        createdAt DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_resignation_user (companyId, userId),
        KEY idx_resignations_company (companyId, createdAt)
      )
    `);
    try {
      await db.query('ALTER TABLE resignations ADD COLUMN noticeAssigned TINYINT NOT NULL DEFAULT 0 AFTER noticePeriodDays');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
    await db.query(
      `UPDATE users u
       INNER JOIN resignations r ON r.userId = u.id AND r.companyId = u.companyId AND r.status = 'Completed'
       SET u.status = 'Active', u.updatedAt = ?
       WHERE u.status = 'Inactive' AND u.role <> 'ADMIN'`,
      [new Date()],
    );
  }

  async list(companyId: string, userId: string, office: boolean) {
    const params: string[] = [companyId];
    let where = 'r.companyId = ?';
    if (!office) {
      where += ' AND r.userId = ?';
      params.push(userId);
    }
    const [rows] = await db.query<ResignationRow[]>(`${SELECT} WHERE ${where} ORDER BY r.createdAt DESC`, params);
    return rows.map(toResignation);
  }

  async create(input: { companyId: string; userId: string; reason: string; noticePeriodDays: number }) {
    const reason = input.reason.trim();
    if (!reason) throw new BadRequestException('reason is required.');
    if (reason.length > 1000) throw new BadRequestException('reason must be 1000 characters or less.');
    const days = Math.round(Number(input.noticePeriodDays) || 30);
    if (days < 1 || days > 365) throw new BadRequestException('noticePeriodDays must be between 1 and 365.');

    const [people] = await db.query<RowDataPacket[]>(
      `SELECT id, status FROM users WHERE id = ? AND companyId = ? LIMIT 1`,
      [input.userId, input.companyId],
    );
    if (!people[0]) throw new BadRequestException('That user is not in this company.');
    if (people[0].status !== 'Active') throw new BadRequestException('Only an active employee can resign.');

    const [existing] = await db.query<RowDataPacket[]>(
      'SELECT id FROM resignations WHERE companyId = ? AND userId = ? LIMIT 1',
      [input.companyId, input.userId],
    );
    if (existing[0]) throw new BadRequestException('A resignation is already filed for this employee.');

    const id = crypto.randomUUID();
    const resignationDate = dayStamp(new Date());
    const lastWorkingDay = dayStamp(addDays(new Date(), days));
    await db.query(
      `INSERT INTO resignations
        (id, companyId, userId, reason, noticePeriodDays, resignationDate, lastWorkingDay, status, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Submitted', ?)`,
      [id, input.companyId, input.userId, reason, days, resignationDate, lastWorkingDay, new Date()],
    );
    return this.one(input.companyId, id);
  }

  async assignNotice(companyId: string, id: string, daysInput: number) {
    const current = await this.one(companyId, id);
    const days = Math.round(Number(daysInput));
    if (days < 1 || days > 365) throw new BadRequestException('noticePeriodDays must be between 1 and 365.');
    const start = new Date(`${current.resignationDate}T00:00:00`);
    const lastWorkingDay = dayStamp(addDays(start, days));
    await db.query(
      'UPDATE resignations SET noticePeriodDays = ?, lastWorkingDay = ?, noticeAssigned = 1 WHERE companyId = ? AND id = ?',
      [days, lastWorkingDay, companyId, id],
    );
    return this.one(companyId, id);
  }

  async updateClearance(companyId: string, id: string, clearance: Record<string, unknown>) {
    const current = await this.one(companyId, id);
    if (current.status === 'Completed') throw new BadRequestException('A completed resignation cannot be changed.');
    const flags = {
      departmentClearance: flag(clearance.departmentClearance),
      assetReturned: flag(clearance.assetReturned),
      financeSettlement: flag(clearance.financeSettlement),
      exitInterviewCompleted: flag(clearance.exitInterviewCompleted),
    };
    await db.query(
      `UPDATE resignations
       SET departmentClearance = ?, assetReturned = ?, financeSettlement = ?, exitInterviewCompleted = ?
       WHERE companyId = ? AND id = ?`,
      [flags.departmentClearance, flags.assetReturned, flags.financeSettlement, flags.exitInterviewCompleted, companyId, id],
    );
    return this.one(companyId, id);
  }

  async approve(companyId: string, id: string, approvedName: string) {
    const current = await this.one(companyId, id);
    if (current.status === 'Completed') throw new BadRequestException('This resignation is already approved.');
    await db.query(
      `UPDATE resignations
       SET status = 'Completed', departmentClearance = 1, assetReturned = 1, financeSettlement = 1, exitInterviewCompleted = 1, approvedName = ?, approvedAt = ?
       WHERE companyId = ? AND id = ?`,
      [approvedName.slice(0, 160), new Date(), companyId, id],
    );
    return this.one(companyId, id);
  }

  async isResigned(userId: string, role: string) {
    if (role === 'ADMIN' || role === 'SUPER_ADMIN') return false;
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id FROM resignations WHERE userId = ? AND noticeAssigned = 1 AND lastWorkingDay < CURDATE() LIMIT 1`,
      [userId],
    );
    return Boolean(rows[0]);
  }

  async officeIds(companyId: string, exceptId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id FROM users WHERE companyId = ? AND status = 'Active' AND role IN ('ADMIN', 'HR') AND id <> ?`,
      [companyId, exceptId],
    );
    return rows.map((row) => String(row.id));
  }

  private async one(companyId: string, id: string) {
    const [rows] = await db.query<ResignationRow[]>(`${SELECT} WHERE r.companyId = ? AND r.id = ? LIMIT 1`, [companyId, id]);
    if (!rows[0]) throw new NotFoundException('Resignation not found.');
    return toResignation(rows[0]);
  }
}

const SELECT = `SELECT r.id, r.companyId, r.userId, r.reason, r.noticePeriodDays, r.noticeAssigned, r.resignationDate, r.lastWorkingDay, r.status,
  r.departmentClearance, r.assetReturned, r.financeSettlement, r.exitInterviewCompleted, r.approvedName, r.approvedAt,
  u.firstName, u.lastName, u.role, d.name AS departmentName
  FROM resignations r
  JOIN users u ON u.id = r.userId
  LEFT JOIN departments d ON d.id = u.departmentId`;

function toResignation(row: ResignationRow) {
  return {
    id: row.id,
    employeeId: row.userId,
    employeeName: `${row.firstName} ${row.lastName}`.trim(),
    employeeCode: `EMP-${row.userId.slice(0, 6).toUpperCase()}`,
    departmentName: row.departmentName || 'General',
    resignationDate: dayStamp(row.resignationDate),
    lastWorkingDay: dayStamp(row.lastWorkingDay),
    noticePeriodDays: Number(row.noticePeriodDays) || 0,
    noticeAssigned: Boolean(row.noticeAssigned),
    reason: row.reason,
    status: row.status === 'Completed' ? 'Completed' : 'Submitted',
    managerApproval: {
      status: row.approvedAt ? 'Approved' : 'Pending',
      approvedAt: row.approvedAt ? new Date(row.approvedAt).toISOString() : undefined,
      notes: row.approvedName || undefined,
    },
    clearance: {
      departmentClearance: Boolean(row.departmentClearance),
      assetReturned: Boolean(row.assetReturned),
      financeSettlement: Boolean(row.financeSettlement),
      exitInterviewCompleted: Boolean(row.exitInterviewCompleted),
    },
  };
}

function flag(value: unknown) {
  return value === true || value === 1 || value === 'true' || value === '1' ? 1 : 0;
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function dayStamp(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function assertResignationOffice(role: string) {
  if (role !== 'ADMIN' && role !== 'HR') throw new ForbiddenException('Only Admin or HR can manage resignations.');
}
