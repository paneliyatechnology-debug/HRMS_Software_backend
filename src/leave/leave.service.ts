import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import { indiaToday } from '../attendance/attendance.logic.js';
import { eachLeaveDate, leaveDayValue, type LeaveDay, type LeavePortion, type LeaveRecord, type LeaveStatus, type LeaveType, type LeaveTypeRecord, type LeaveWriteInput } from './leave.model.js';

interface LeaveTypeRow extends RowDataPacket {
  id: string;
  companyId: string;
  name: string;
  daysPerYear: number | null;
  usedDays?: number | string | null;
  createdAt: Date;
  updatedAt: Date;
}

const toLeaveType = (row: LeaveTypeRow): LeaveTypeRecord => {
  const daysPerYear = row.daysPerYear == null ? null : Number(row.daysPerYear);
  const usedDays = Math.round((Number(row.usedDays || 0) + Number.EPSILON) * 10) / 10;
  return {
    id: row.id,
    companyId: row.companyId,
    name: row.name,
    daysPerYear,
    usedDays,
    remainingDays: daysPerYear == null ? null : Math.max(0, Math.round((daysPerYear - usedDays) * 10) / 10),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
};

interface LeaveRow extends RowDataPacket {
  id: string;
  companyId: string;
  companyName: string | null;
  userId: string;
  userName: string | null;
  appliedBy: string;
  appliedByName: string | null;
  leaveType: LeaveType | null;
  startDate: string;
  endDate: string;
  reason: string | null;
  status: LeaveStatus;
  response: string | null;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const LEAVE_SELECT = `SELECT l.id, l.companyId, c.name AS companyName, l.userId,
  TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
  l.appliedBy,
  TRIM(CONCAT(IFNULL(actor.firstName, ''), ' ', IFNULL(actor.lastName, ''))) AS appliedByName,
  l.leaveType,
  DATE_FORMAT(l.startDate, '%Y-%m-%d') AS startDate,
  DATE_FORMAT(l.endDate, '%Y-%m-%d') AS endDate,
  l.reason, l.status, l.response, l.reviewedBy,
  TRIM(CONCAT(IFNULL(reviewer.firstName, ''), ' ', IFNULL(reviewer.lastName, ''))) AS reviewedByName,
  l.reviewedAt, l.createdAt, l.updatedAt
  FROM leave_requests l
  LEFT JOIN companies c ON c.id = l.companyId
  LEFT JOIN users u ON u.id = l.userId
  LEFT JOIN users actor ON actor.id = l.appliedBy
  LEFT JOIN users reviewer ON reviewer.id = l.reviewedBy`;

const toLeave = (row: LeaveRow): LeaveRecord => ({
  id: row.id,
  companyId: row.companyId,
  companyName: row.companyName ?? null,
  userId: row.userId,
  userName: row.userName?.trim() || null,
  appliedBy: row.appliedBy,
  appliedByName: row.appliedByName?.trim() || null,
  leaveType: row.leaveType,
  startDate: row.startDate,
  endDate: row.endDate,
  days: [],
  totalDays: 0,
  reason: row.reason,
  status: row.status,
  response: row.response,
  reviewedBy: row.reviewedBy,
  reviewedByName: row.reviewedByName?.trim() || null,
  reviewedAt: row.reviewedAt ? new Date(row.reviewedAt).toISOString() : null,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

@Injectable()
export class LeaveService {
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS leave_requests (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        appliedBy VARCHAR(36) NOT NULL,
        startDate DATE NOT NULL,
        endDate DATE NOT NULL,
        reason VARCHAR(500) NULL,
        status ENUM('Pending','Approved','Rejected') NOT NULL DEFAULT 'Pending',
        response VARCHAR(500) NULL,
        reviewedBy VARCHAR(36) NULL,
        reviewedAt DATETIME NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_leave_company (companyId),
        KEY idx_leave_user (userId),
        KEY idx_leave_status (status)
      )
    `);
    for (const statement of [
      'ALTER TABLE leave_requests ADD COLUMN appliedBy VARCHAR(36) NULL AFTER userId',
      'ALTER TABLE leave_requests ADD COLUMN reason VARCHAR(500) NULL AFTER endDate',
      'ALTER TABLE leave_requests ADD COLUMN response VARCHAR(500) NULL AFTER status',
      'ALTER TABLE leave_requests ADD COLUMN reviewedBy VARCHAR(36) NULL AFTER response',
      'ALTER TABLE leave_requests ADD COLUMN reviewedAt DATETIME NULL AFTER reviewedBy',
      'ALTER TABLE leave_requests ADD COLUMN updatedAt DATETIME NULL AFTER createdAt',
      'ALTER TABLE leave_requests ADD COLUMN leaveType VARCHAR(80) NULL AFTER appliedBy',
      `ALTER TABLE leave_requests MODIFY status ENUM('Pending','Approved','Rejected','Cancelled') NOT NULL DEFAULT 'Pending'`,
    ]) {
      try {
        await db.query(statement);
      } catch (error: any) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS leave_days (
        id VARCHAR(36) NOT NULL,
        leaveId VARCHAR(36) NOT NULL,
        workDate DATE NOT NULL,
        dayPortion ENUM('First Half','Full Day','Second Half') NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_leave_day (leaveId, workDate),
        KEY idx_leave_day_date (workDate)
      )
    `);
    try {
      await db.query('ALTER TABLE leave_requests MODIFY COLUMN leaveType VARCHAR(80) NULL');
    } catch (error: any) {
      if (error?.code !== 'ER_BAD_FIELD_ERROR') throw error;
    }
    await this.backfillDays();
    await this.ensureLeaveTypes();
    await this.ensureMixedDemo();
  }

  async create(input: LeaveWriteInput): Promise<LeaveRecord> {
    const dates = input.days.map((day) => day.date).sort();
    const startDate = dates[0];
    const endDate = dates[dates.length - 1];
    if (await this.conflicts(input.companyId, input.userId, input.days)) {
      throw new BadRequestException('This person already has leave covering one of these days.');
    }
    await this.assertYearlyBalance(input.companyId, input.userId, input.leaveType, input.days);
    const now = new Date();
    const id = crypto.randomUUID();
    await db.query<ResultSetHeader>(
      `INSERT INTO leave_requests
        (id, companyId, userId, appliedBy, leaveType, startDate, endDate, reason, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
      [id, input.companyId, input.userId, input.appliedBy, input.leaveType, startDate, endDate, input.reason?.trim() || null, now, now],
    );
    for (const day of input.days) {
      await db.query(
        'INSERT INTO leave_days (id, leaveId, workDate, dayPortion) VALUES (?, ?, ?, ?)',
        [crypto.randomUUID(), id, day.date, day.portion],
      );
    }
    return this.findOne(id);
  }

  async decide(id: string, status: 'Approved' | 'Rejected', response: string, reviewedBy: string): Promise<LeaveRecord> {
    const now = new Date();
    const [result] = await db.query<ResultSetHeader>(
      `UPDATE leave_requests
       SET status = ?, response = ?, reviewedBy = ?, reviewedAt = ?, updatedAt = ?
       WHERE id = ? AND status = 'Pending'`,
      [status, response.trim(), reviewedBy, now, now, id],
    );
    if (!result.affectedRows) throw new BadRequestException('Only a pending leave can be accepted or rejected.');
    return this.findOne(id);
  }

  async cancel(id: string, userId: string, reason: string): Promise<LeaveRecord> {
    const current = await this.findOne(id);
    if (current.userId !== userId) throw new BadRequestException('You can cancel only your own leave.');
    if (current.status !== 'Pending' && current.status !== 'Approved') {
      throw new BadRequestException('This leave cannot be cancelled.');
    }
    if (current.endDate < indiaToday()) throw new BadRequestException('This leave has already ended.');
    const now = new Date();
    const [result] = await db.query<ResultSetHeader>(
      `UPDATE leave_requests
       SET status = 'Cancelled', response = ?, updatedAt = ?
       WHERE id = ? AND userId = ? AND status IN ('Pending', 'Approved')`,
      [reason.trim(), now, id, userId],
    );
    if (!result.affectedRows) throw new BadRequestException('This leave cannot be cancelled.');
    return this.findOne(id);
  }

  async findPage(input: {
    companyId: string;
    userId?: string;
    roles?: string[];
    includeUserId?: string;
    status?: LeaveStatus;
    page: number;
    limit: number;
  }) {
    const where = ['l.companyId = ?'];
    const params: Array<string | number> = [input.companyId];
    if (input.userId) {
      where.push('l.userId = ?');
      params.push(input.userId);
    } else if (input.roles?.length) {
      const roleSql = `u.role IN (${input.roles.map(() => '?').join(',')})`;
      if (input.includeUserId) {
        where.push(`(${roleSql} OR l.userId = ?)`);
        params.push(...input.roles, input.includeUserId);
      } else {
        where.push(roleSql);
        params.push(...input.roles);
      }
    }
    if (input.status) {
      where.push('l.status = ?');
      params.push(input.status);
    }
    const clause = `WHERE ${where.join(' AND ')}`;
    const [countRows] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM leave_requests l LEFT JOIN users u ON u.id = l.userId ${clause}`,
      params,
    );
    const total = Number(countRows[0]?.total || 0);
    const offset = (input.page - 1) * input.limit;
    const [rows] = await db.query<LeaveRow[]>(
      `${LEAVE_SELECT} ${clause} ORDER BY l.createdAt DESC LIMIT ? OFFSET ?`,
      [...params, input.limit, offset],
    );
    const data = await this.attachDays(rows.map(toLeave));
    return {
      data,
      page: input.page,
      limit: input.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / input.limit)),
    };
  }

  async findOne(id: string): Promise<LeaveRecord> {
    const [rows] = await db.query<LeaveRow[]>(`${LEAVE_SELECT} WHERE l.id = ? LIMIT 1`, [id]);
    if (!rows[0]) throw new NotFoundException('Leave not found.');
    const [leave] = await this.attachDays([toLeave(rows[0])]);
    return leave;
  }

  async requireType(companyId: string, value: unknown) {
    const name = String(value || '').trim();
    if (!name) throw new BadRequestException('leaveType is required.');
    const found = await this.findTypeByName(companyId, name);
    if (!found) throw new BadRequestException('Leave type was not found for this company.');
    return found.name;
  }

  async listTypes(companyId: string, userId: string, year: number) {
    const [rows] = await db.query<LeaveTypeRow[]>(
      `SELECT t.id, t.companyId, t.name, t.daysPerYear, t.createdAt, t.updatedAt,
        COALESCE((
          SELECT SUM(CASE d.dayPortion WHEN 'Full Day' THEN 1 ELSE 0.5 END)
          FROM leave_days d
          JOIN leave_requests l ON l.id = d.leaveId
          WHERE l.companyId = t.companyId AND l.userId = ? AND l.leaveType = t.name
            AND l.status IN ('Pending','Approved') AND YEAR(d.workDate) = ?
        ), 0) AS usedDays
       FROM leave_types t
       WHERE t.companyId = ?
       ORDER BY t.name`,
      [userId, year, companyId],
    );
    const data = rows.map(toLeaveType);
    const yearlyDays = data.reduce((sum, type) => sum + (type.daysPerYear ?? 0), 0);
    return { year, userId, yearlyDays, data };
  }

  async createType(companyId: string, name: string, daysPerYear: number | null): Promise<LeaveTypeRecord> {
    if (await this.findTypeByName(companyId, name)) throw new ConflictException('This leave type already exists.');
    const now = new Date();
    const id = crypto.randomUUID();
    await db.query('INSERT INTO leave_types (id, companyId, name, daysPerYear, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)', [
      id,
      companyId,
      name,
      daysPerYear,
      now,
      now,
    ]);
    return this.findType(companyId, id);
  }

  async updateType(companyId: string, id: string, name: string, daysPerYear: number | null | undefined): Promise<LeaveTypeRecord> {
    const current = await this.findType(companyId, id);
    const taken = await this.findTypeByName(companyId, name);
    if (taken && taken.id !== id) throw new ConflictException('This leave type already exists.');
    const now = new Date();
    const nextDays = daysPerYear === undefined ? current.daysPerYear : daysPerYear;
    await db.query('UPDATE leave_types SET name = ?, daysPerYear = ?, updatedAt = ? WHERE id = ? AND companyId = ?', [name, nextDays, now, id, companyId]);
    if (current.name !== name) {
      await db.query('UPDATE leave_requests SET leaveType = ?, updatedAt = ? WHERE companyId = ? AND leaveType = ?', [
        name,
        now,
        companyId,
        current.name,
      ]);
    }
    return this.findType(companyId, id);
  }

  async deleteType(companyId: string, id: string) {
    const current = await this.findType(companyId, id);
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT id FROM leave_requests WHERE companyId = ? AND leaveType = ? LIMIT 1',
      [companyId, current.name],
    );
    if (rows[0]) throw new BadRequestException('This leave type is used on a leave request.');
    await db.query('DELETE FROM leave_types WHERE id = ? AND companyId = ?', [id, companyId]);
  }

  private async attachDays(records: LeaveRecord[]) {
    if (!records.length) return records;
    const ids = records.map((record) => record.id);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT leaveId, DATE_FORMAT(workDate, '%Y-%m-%d') AS workDate, dayPortion AS \`portion\`
       FROM leave_days WHERE leaveId IN (${ids.map(() => '?').join(',')}) ORDER BY workDate`,
      ids,
    );
    const grouped = new Map<string, LeaveDay[]>();
    for (const row of rows) {
      const leaveId = String(row.leaveId);
      const days = grouped.get(leaveId) || [];
      days.push({ date: String(row.workDate), portion: row.portion as LeavePortion });
      grouped.set(leaveId, days);
    }
    for (const record of records) {
      record.days = grouped.get(record.id) || [];
      record.totalDays = record.days.reduce((sum, day) => sum + leaveDayValue(day.portion), 0);
    }
    return records;
  }

  private async conflicts(companyId: string, userId: string, days: LeaveDay[]) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(d.workDate, '%Y-%m-%d') AS workDate, d.dayPortion AS \`portion\`
       FROM leave_days d
       JOIN leave_requests l ON l.id = d.leaveId
       WHERE l.companyId = ? AND l.userId = ? AND l.status IN ('Pending','Approved')
         AND d.workDate IN (${days.map(() => '?').join(',')})`,
      [companyId, userId, ...days.map((day) => day.date)],
    );
    return rows.some((row) => {
      const next = days.find((day) => day.date === String(row.workDate));
      if (!next) return false;
      const existing = String(row.portion);
      return existing === 'Full Day' || next.portion === 'Full Day' || existing === next.portion;
    });
  }

  private async findType(companyId: string, id: string) {
    const [rows] = await db.query<LeaveTypeRow[]>(
      'SELECT id, companyId, name, daysPerYear, createdAt, updatedAt FROM leave_types WHERE id = ? AND companyId = ? LIMIT 1',
      [id, companyId],
    );
    if (!rows[0]) throw new NotFoundException('Leave type not found.');
    return toLeaveType(rows[0]);
  }

  private async findTypeByName(companyId: string, name: string) {
    const [rows] = await db.query<LeaveTypeRow[]>(
      'SELECT id, companyId, name, daysPerYear, createdAt, updatedAt FROM leave_types WHERE companyId = ? AND LOWER(name) = ? LIMIT 1',
      [companyId, name.toLowerCase()],
    );
    return rows[0] ? toLeaveType(rows[0]) : null;
  }

  private async ensureLeaveTypes() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS leave_types (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        name VARCHAR(80) NOT NULL,
        daysPerYear INT NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_leave_type_name (companyId, name)
      )
    `);
    try {
      await db.query('ALTER TABLE leave_types ADD COLUMN daysPerYear INT NULL AFTER name');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
  }

  private async assertYearlyBalance(companyId: string, userId: string, leaveType: string, days: LeaveDay[]) {
    const type = await this.findTypeByName(companyId, leaveType);
    if (!type || type.daysPerYear == null) return;
    const requestedByYear = new Map<number, number>();
    for (const day of days) {
      const year = Number(day.date.slice(0, 4));
      requestedByYear.set(year, (requestedByYear.get(year) || 0) + leaveDayValue(day.portion));
    }
    for (const [year, requested] of requestedByYear) {
      const used = await this.usedLeaveDays(companyId, userId, type.name, year);
      if (used + requested > type.daysPerYear) {
        const left = Math.max(0, Math.round((type.daysPerYear - used) * 10) / 10);
        throw new BadRequestException(`${type.name} leave has ${left} day(s) left in ${year}.`);
      }
    }
  }

  private async usedLeaveDays(companyId: string, userId: string, leaveType: string, year: number) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT COALESCE(SUM(CASE d.dayPortion WHEN 'Full Day' THEN 1 ELSE 0.5 END), 0) AS usedDays
       FROM leave_days d
       JOIN leave_requests l ON l.id = d.leaveId
       WHERE l.companyId = ? AND l.userId = ? AND l.leaveType = ? AND l.status IN ('Pending','Approved') AND YEAR(d.workDate) = ?`,
      [companyId, userId, leaveType, year],
    );
    return Number(rows[0]?.usedDays || 0);
  }

  private async backfillDays() {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT l.id, DATE_FORMAT(l.startDate, '%Y-%m-%d') AS startDate, DATE_FORMAT(l.endDate, '%Y-%m-%d') AS endDate
       FROM leave_requests l
       WHERE NOT EXISTS (SELECT 1 FROM leave_days d WHERE d.leaveId = l.id)`,
    );
    for (const row of rows) {
      for (const date of eachLeaveDate(String(row.startDate), String(row.endDate))) {
        await db.query('INSERT INTO leave_days (id, leaveId, workDate, dayPortion) VALUES (?, ?, ?, ?)', [
          crypto.randomUUID(),
          row.id,
          date,
          'Full Day',
        ]);
      }
    }
  }

  private async ensureMixedDemo() {
    const id = 'demo-leave-mixed-ravi';
    const companyId = '92744968-6ab2-4dd7-a807-2961fe054790';
    const userId = '868a68ba-bf21-46fb-952e-b04283fd0e8c';
    const adminId = 'f429b125-10a0-42f9-9ae1-8f9563ed22e3';
    const [existing] = await db.query<RowDataPacket[]>('SELECT id FROM leave_requests WHERE id = ? LIMIT 1', [id]);
    if (existing[0]) return;
    const [user] = await db.query<RowDataPacket[]>('SELECT id FROM users WHERE id = ? AND companyId = ? LIMIT 1', [userId, companyId]);
    if (!user[0]) return;
    const days: LeaveDay[] = [
      { date: '2026-12-22', portion: 'First Half' },
      { date: '2026-12-23', portion: 'Full Day' },
      { date: '2026-12-24', portion: 'Second Half' },
      { date: '2026-12-25', portion: 'First Half' },
    ];
    if (await this.conflicts(companyId, userId, days)) return;
    const now = new Date();
    await db.query(
      `INSERT INTO leave_requests
        (id, companyId, userId, appliedBy, leaveType, startDate, endDate, reason, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, 'Casual', '2026-12-22', '2026-12-25', 'Four day mixed leave', 'Pending', ?, ?)`,
      [id, companyId, userId, adminId, now, now],
    );
    for (const day of days) {
      await db.query('INSERT INTO leave_days (id, leaveId, workDate, dayPortion) VALUES (?, ?, ?, ?)', [
        crypto.randomUUID(),
        id,
        day.date,
        day.portion,
      ]);
    }
  }
}
