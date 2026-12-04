import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { db } from '../config/database.js';
import {
  ATTENDANCE_STATUSES,
  LOCKED_STATUSES,
  type AttendanceAudit,
  type AttendanceLogic,
  type AttendancePunch,
  type AttendanceRecord,
  type AttendanceSettings,
  type AttendanceStatus,
  type HolidayRecord,
  type PunchType,
  type WorkMode,
} from './attendance.model.js';
import {
  computeDay,
  formatHours,
  indiaDateString,
  indiaToday,
  isRealDate,
  minutesBetween,
  monthBounds,
  punchSequenceError,
  weekdayIndex,
  zonedDateTime,
  type PunchPoint,
} from './attendance.logic.js';

interface AttendanceRow extends RowDataPacket {
  id: string;
  companyId: string;
  companyName: string | null;
  userId: string;
  userName: string | null;
  workDate: string;
  status: AttendanceStatus;
  statusLocked: number;
  workMode: WorkMode;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  totalMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  overtimeMinutes: number;
  missingPunch: number;
  note: string | null;
  punchCount: number;
  createdAt: Date;
  updatedAt: Date;
}

interface PunchRow extends RowDataPacket {
  id: string;
  attendanceId: string;
  type: PunchType;
  punchedAt: Date;
  photoUrl?: string | null;
}

interface SettingsRow extends RowDataPacket {
  companyId: string;
  shiftStart: string;
  shiftEnd: string;
  graceMinutes: number;
  weeklyOffs: string;
  saturdayRule?: string;
  kioskVoiceLang?: string;
  kioskVoiceGender?: string;
}

interface HolidayRow extends RowDataPacket {
  id: string;
  companyId: string;
  holidayDate: string;
  name: string;
  createdAt: Date;
}

interface AuditRow extends RowDataPacket {
  id: string;
  attendanceId: string;
  actorId: string;
  actorName: string | null;
  action: 'update' | 'correction';
  reason: string | null;
  beforeJson: string;
  afterJson: string;
  createdAt: Date;
}

const ATTENDANCE_SELECT = `SELECT a.id, a.companyId, c.name AS companyName, a.userId,
  TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
  a.workDate, a.status, a.statusLocked, a.workMode, a.checkInAt, a.checkOutAt,
  a.totalMinutes, a.lateMinutes, a.earlyMinutes, a.overtimeMinutes, a.missingPunch, a.note,
  (SELECT COUNT(*) FROM attendance_punches p WHERE p.attendanceId = a.id) AS punchCount,
  a.createdAt, a.updatedAt
  FROM attendance a
  LEFT JOIN companies c ON c.id = a.companyId
  LEFT JOIN users u ON u.id = a.userId`;

const toIso = (value: Date | null) => (value ? new Date(value).toISOString() : null);

const toAttendance = (row: AttendanceRow): AttendanceRecord => ({
  id: row.id,
  companyId: row.companyId,
  companyName: row.companyName ?? null,
  userId: row.userId,
  userName: row.userName?.trim() || null,
  workDate: String(row.workDate).slice(0, 10),
  status: row.status,
  statusLocked: Boolean(row.statusLocked),
  workMode: row.workMode,
  checkInAt: toIso(row.checkInAt),
  checkOutAt: toIso(row.checkOutAt),
  totalMinutes: Number(row.totalMinutes || 0),
  totalHours: formatHours(Number(row.totalMinutes || 0)),
  lateMinutes: Number(row.lateMinutes || 0),
  earlyMinutes: Number(row.earlyMinutes || 0),
  overtimeMinutes: Number(row.overtimeMinutes || 0),
  missingPunch: Boolean(row.missingPunch),
  note: row.note,
  punchCount: Number(row.punchCount || 0),
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

const toPunch = (row: PunchRow): AttendancePunch => ({
  id: row.id,
  attendanceId: row.attendanceId,
  type: row.type,
  punchedAt: new Date(row.punchedAt).toISOString(),
  photoUrl: row.photoUrl || null,
});

@Injectable()
export class AttendanceService {
  private departmentColumn: string | null | undefined;

  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS attendance_settings (
        companyId VARCHAR(36) NOT NULL,
        shiftStart CHAR(5) NOT NULL,
        shiftEnd CHAR(5) NOT NULL,
        graceMinutes INT NOT NULL,
        weeklyOffs VARCHAR(20) NOT NULL,
        saturdayRule VARCHAR(20) NOT NULL DEFAULT 'none',
        updatedAt DATETIME NOT NULL,
      PRIMARY KEY (companyId)
    )
    `);
    for (const column of [
      `ADD COLUMN saturdayRule VARCHAR(20) NOT NULL DEFAULT 'none'`,
      `ADD COLUMN kioskVoiceLang VARCHAR(16) NOT NULL DEFAULT 'en-IN'`,
      `ADD COLUMN kioskVoiceGender VARCHAR(12) NOT NULL DEFAULT 'female'`,
    ]) {
      try {
        await db.query(`ALTER TABLE attendance_settings ${column}`);
      } catch (error: any) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS holidays (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        holidayDate CHAR(10) NOT NULL,
        name VARCHAR(120) NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_holidays_company_date (companyId, holidayDate)
      )
    `);
    try {
      await db.query('ALTER TABLE holidays ADD INDEX idx_holidays_company_date (companyId, holidayDate)');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_KEYNAME') throw error;
    }
    try {
      await db.query('ALTER TABLE holidays DROP INDEX uq_holidays_company_date');
    } catch (error: any) {
      if (error?.code !== 'ER_CANT_DROP_FIELD_OR_KEY') throw error;
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS company_events (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        eventDate CHAR(10) NOT NULL,
        title VARCHAR(160) NOT NULL,
        category VARCHAR(30) NOT NULL DEFAULT 'Other',
        description VARCHAR(500) NULL,
        createdBy VARCHAR(36) NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_company_events_date (companyId, eventDate)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS attendance (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        workDate CHAR(10) NOT NULL,
        status VARCHAR(32) NOT NULL,
        statusLocked TINYINT NOT NULL DEFAULT 0,
        workMode VARCHAR(20) NOT NULL,
        checkInAt DATETIME NULL,
        checkOutAt DATETIME NULL,
        totalMinutes INT NOT NULL DEFAULT 0,
        lateMinutes INT NOT NULL DEFAULT 0,
        earlyMinutes INT NOT NULL DEFAULT 0,
        overtimeMinutes INT NOT NULL DEFAULT 0,
        missingPunch TINYINT NOT NULL DEFAULT 0,
        note VARCHAR(255) NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_attendance_user_day (companyId, userId, workDate),
        KEY idx_attendance_company_date (companyId, workDate),
        KEY idx_attendance_user (userId)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS attendance_punches (
        id VARCHAR(36) NOT NULL,
        attendanceId VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        workDate CHAR(10) NOT NULL,
        type ENUM('IN','OUT') NOT NULL,
        punchedAt DATETIME NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_attendance_punches_day (attendanceId, punchedAt)
      )
    `);
    await db.query(`ALTER TABLE attendance_punches MODIFY type ENUM('IN','OUT','BREAK_START','BREAK_END') NOT NULL`);
    try {
      await db.query('ALTER TABLE attendance_punches ADD COLUMN photoUrl VARCHAR(500) NULL AFTER punchedAt');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS attendance_audits (
        id VARCHAR(36) NOT NULL,
        attendanceId VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        actorId VARCHAR(36) NOT NULL,
        action VARCHAR(20) NOT NULL,
        reason VARCHAR(255) NULL,
        beforeJson TEXT NOT NULL,
        afterJson TEXT NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_attendance_audits_day (attendanceId)
      )
    `);
  }

  async getSettings(companyId: string): Promise<AttendanceSettings> {
    const [rows] = await db.query<SettingsRow[]>('SELECT * FROM attendance_settings WHERE companyId = ? LIMIT 1', [companyId]);
    const row = rows[0];
    if (!row) {
      return {
        companyId,
        shiftStart: '09:30',
        shiftEnd: '18:30',
        graceMinutes: 15,
        weeklyOffs: [0],
        saturdayRule: 'none',
        kioskVoiceLang: 'en-IN',
        kioskVoiceGender: 'female',
      };
    }
    return {
      companyId,
      shiftStart: row.shiftStart,
      shiftEnd: row.shiftEnd,
      graceMinutes: Number(row.graceMinutes),
      weeklyOffs: String(row.weeklyOffs || '').split(',').map((day) => day.trim()).filter(Boolean).map(Number).filter((day) => day >= 0 && day <= 6),
      saturdayRule: row.saturdayRule || 'none',
      kioskVoiceLang: row.kioskVoiceLang || 'en-IN',
      kioskVoiceGender: row.kioskVoiceGender === 'male' ? 'male' : 'female',
    };
  }

  async saveKioskVoice(companyId: string, input: { kioskVoiceLang: string; kioskVoiceGender: 'female' | 'male' }) {
    const current = await this.getSettings(companyId);
    const now = new Date();
    await db.query(
      `INSERT INTO attendance_settings (companyId, shiftStart, shiftEnd, graceMinutes, weeklyOffs, saturdayRule, kioskVoiceLang, kioskVoiceGender, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE kioskVoiceLang = VALUES(kioskVoiceLang), kioskVoiceGender = VALUES(kioskVoiceGender), updatedAt = VALUES(updatedAt)`,
      [
        companyId,
        current.shiftStart,
        current.shiftEnd,
        current.graceMinutes,
        current.weeklyOffs.join(','),
        current.saturdayRule || 'none',
        input.kioskVoiceLang,
        input.kioskVoiceGender,
        now,
      ],
    );
    return {
      kioskVoiceLang: input.kioskVoiceLang,
      kioskVoiceGender: input.kioskVoiceGender,
    };
  }

  async getWeekendRules(companyId: string) {
    return this.weekendRules(companyId);
  }

  async saveWeekendRules(companyId: string, weekendDays: number[], saturdayRule: string) {
    const current = await this.getSettings(companyId);
    const alwaysOff = weekendDays.filter((day) => day !== 6 || saturdayRule === 'all');
    const now = new Date();
    await db.query(
      `INSERT INTO attendance_settings (companyId, shiftStart, shiftEnd, graceMinutes, weeklyOffs, saturdayRule, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE weeklyOffs = VALUES(weeklyOffs), saturdayRule = VALUES(saturdayRule), updatedAt = VALUES(updatedAt)`,
      [companyId, current.shiftStart, current.shiftEnd, current.graceMinutes, alwaysOff.join(','), saturdayRule, now],
    );
    return this.weekendRules(companyId);
  }

  private async weekendRules(companyId: string) {
    const settings = await this.getSettings(companyId);
    let saturdayRule = this.saturdayRuleOf(settings);
    if (saturdayRule === 'none' && settings.weeklyOffs.includes(6)) saturdayRule = 'all';
    const weekendDays = saturdayRule === 'none'
      ? settings.weeklyOffs.filter((day) => day !== 6)
      : [...new Set([...settings.weeklyOffs.filter((day) => day !== 6), 6])].sort((a, b) => a - b);
    return { weekendDays, saturdayRule };
  }

  private saturdayRuleOf(settings: { weeklyOffs: number[]; saturdayRule?: string }) {
    const rule = settings.saturdayRule || 'none';
    if (rule === 'all' || rule === 'alternate_2_4' || rule === 'alternate_1_3') return rule;
    return 'none';
  }

  async saveSettings(companyId: string, input: { shiftStart: string; shiftEnd: string; graceMinutes: number; weeklyOffs: number[] }) {
    const now = new Date();
    await db.query(
      `INSERT INTO attendance_settings (companyId, shiftStart, shiftEnd, graceMinutes, weeklyOffs, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE shiftStart = VALUES(shiftStart), shiftEnd = VALUES(shiftEnd),
         graceMinutes = VALUES(graceMinutes), weeklyOffs = VALUES(weeklyOffs), updatedAt = VALUES(updatedAt)`,
      [companyId, input.shiftStart, input.shiftEnd, input.graceMinutes, input.weeklyOffs.join(','), now],
    );
    return this.getSettings(companyId);
  }

  async listHolidays(companyId: string, year?: number): Promise<HolidayRecord[]> {
    const params: Array<string | number> = [companyId];
    let sql = 'SELECT * FROM holidays WHERE companyId = ?';
    if (year) {
      sql += ' AND holidayDate LIKE ?';
      params.push(`${year}-%`);
    }
    sql += ' ORDER BY holidayDate ASC, createdAt ASC';
    const [rows] = await db.query<HolidayRow[]>(sql, params);
    return rows.map((row) => ({
      id: row.id,
      companyId: row.companyId,
      date: String(row.holidayDate).slice(0, 10),
      name: row.name,
      createdAt: new Date(row.createdAt).toISOString(),
    }));
  }

  async createHoliday(companyId: string, date: string, name: string) {
    if (!isRealDate(date)) throw new BadRequestException('date must be YYYY-MM-DD.');
    const cleanName = name.trim();
    if (!cleanName) throw new BadRequestException('name is required.');
    const [existing] = await db.query<RowDataPacket[]>(
      'SELECT id FROM holidays WHERE companyId = ? AND LEFT(holidayDate, 10) = ? AND LOWER(TRIM(name)) = LOWER(?) LIMIT 1',
      [companyId, date, cleanName],
    );
    if (existing[0]) {
      throw new BadRequestException('This holiday is already added on that date.');
    }
    const id = crypto.randomUUID();
    await db.query('INSERT INTO holidays (id, companyId, holidayDate, name, createdAt) VALUES (?, ?, ?, ?, ?)', [
      id,
      companyId,
      date,
      cleanName,
      new Date(),
    ]);
    const holidays = await this.listHolidays(companyId);
    return holidays.find((holiday) => holiday.id === id)!;
  }

  async deleteHoliday(companyId: string, id: string) {
    const [result] = await db.query<ResultSetHeader>('DELETE FROM holidays WHERE id = ? AND companyId = ?', [id, companyId]);
    if (!result.affectedRows) throw new NotFoundException('Holiday not found.');
  }

  async listEvents(companyId: string, year?: number) {
    const targetYear = year || Number(indiaToday().slice(0, 4));
    const params: Array<string | number> = [companyId];
    let sql = 'SELECT id, companyId, eventDate, title, category, description, createdAt FROM company_events WHERE companyId = ?';
    if (year) {
      sql += ' AND eventDate LIKE ?';
      params.push(`${year}-%`);
    }
    sql += ' ORDER BY eventDate ASC, createdAt ASC';
    const [customRows] = await db.query<RowDataPacket[]>(sql, params);
    const customEvents = customRows.map((row) => ({
      id: String(row.id),
      companyId: String(row.companyId),
      date: String(row.eventDate).slice(0, 10),
      title: String(row.title),
      category: String(row.category || 'Other'),
      description: row.description ? String(row.description) : null,
      source: 'custom' as const,
      employeeId: null as string | null,
      createdAt: new Date(row.createdAt).toISOString(),
    }));

    const [birthRows] = await db.query<RowDataPacket[]>(
      `SELECT id, firstName, lastName, dateOfBirth
       FROM users
       WHERE companyId = ? AND deletedAt IS NULL AND status = 'Active'
         AND dateOfBirth IS NOT NULL AND dateOfBirth <> ''`,
      [companyId],
    );
    const birthdayEvents = birthRows
      .map((row) => {
        const dob = String(row.dateOfBirth || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
        const mmdd = dob.slice(5, 10);
        const fullName = `${String(row.firstName || '').trim()} ${String(row.lastName || '').trim()}`.trim();
        return {
          id: `birthday-${row.id}-${targetYear}`,
          companyId,
          date: `${targetYear}-${mmdd}`,
          title: `${fullName}'s Birthday`,
          category: 'Birthday',
          description: `Birthday (${dob})`,
          source: 'birthday' as const,
          employeeId: String(row.id),
          createdAt: `${targetYear}-${mmdd}T00:00:00.000Z`,
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));

    return [...customEvents, ...birthdayEvents].sort((a, b) => a.date.localeCompare(b.date));
  }

  async createEvent(
    companyId: string,
    createdBy: string,
    input: { date: string; title: string; category?: string; description?: string },
  ) {
    if (!isRealDate(input.date)) throw new BadRequestException('date must be YYYY-MM-DD.');
    const cleanTitle = input.title.trim();
    if (!cleanTitle) throw new BadRequestException('title is required.');
    const allowed = new Set(['Birthday', 'Anniversary', 'Celebration', 'Meeting', 'Other']);
    const rawCat = String(input.category || 'Other').trim();
    const category = allowed.has(rawCat) ? rawCat : 'Other';
    const description = input.description?.trim() ? input.description.trim().slice(0, 500) : null;
    const id = crypto.randomUUID();
    const now = new Date();
    await db.query(
      'INSERT INTO company_events (id, companyId, eventDate, title, category, description, createdBy, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, companyId, input.date, cleanTitle.slice(0, 160), category, description, createdBy, now],
    );
    return {
      id,
      companyId,
      date: input.date,
      title: cleanTitle.slice(0, 160),
      category,
      description,
      source: 'custom' as const,
      employeeId: null,
      createdAt: now.toISOString(),
    };
  }

  async deleteEvent(companyId: string, id: string) {
    const [result] = await db.query<ResultSetHeader>('DELETE FROM company_events WHERE id = ? AND companyId = ?', [id, companyId]);
    if (!result.affectedRows) throw new NotFoundException('Event not found.');
  }

  async checkIn(userId: string, companyId: string, input: { workMode?: WorkMode; note?: string | null; photoUrl?: string | null }) {
    const workDate = indiaToday();
    await this.assertPunchAllowed(companyId, userId, workDate);
    const settings = await this.getSettings(companyId);
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const attendanceId = await this.lockOrCreate(conn, { companyId, userId, workDate, workMode: input.workMode || 'Office' });
      const row = await this.mustRow(conn, attendanceId);
      if (row.statusLocked && LOCKED_STATUSES.includes(row.status)) {
        throw new BadRequestException(lockedDayMessage(row.status));
      }
      const punches = await this.punchRows(conn, attendanceId);
      const lastType = punches.at(-1)?.type;
      if (punches.some((punch) => punch.type === 'IN')) {
        throw new BadRequestException('Clock in is allowed only once today.');
      }
      if (lastType === 'BREAK_START') throw new BadRequestException('End the break before clocking in again.');
      await this.insertPunch(conn, { attendanceId, companyId, userId, workDate, type: 'IN', punchedAt: new Date(), photoUrl: input.photoUrl || null });
      await this.recalculate(conn, attendanceId, settings, { workMode: input.workMode, note: input.note });
      await conn.commit();
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      conn.release();
    }
    return this.logicFor(companyId, userId, workDate);
  }

  async resolveActiveWorkDate(companyId: string, userId: string): Promise<string> {
    const today = indiaToday();
    const [todayRows] = await db.query<RowDataPacket[]>(
      `SELECT a.id FROM attendance a
       WHERE a.companyId = ? AND a.userId = ? AND a.workDate = ?
         AND EXISTS (SELECT 1 FROM attendance_punches p WHERE p.attendanceId = a.id)
       LIMIT 1`,
      [companyId, userId, today],
    );
    if (todayRows.length > 0) return today;

    const yesterday = shiftDateDays(today, -1);
    const [prevRows] = await db.query<RowDataPacket[]>(
      `SELECT a.id, a.checkInAt FROM attendance a
       WHERE a.companyId = ? AND a.userId = ? AND a.workDate = ?
         AND a.missingPunch = 1 AND a.checkOutAt IS NULL
         AND (a.statusLocked = 0 OR a.status NOT IN ('Leave', 'Holiday', 'Weekly Off', 'Absent'))
       LIMIT 1`,
      [companyId, userId, yesterday],
    );
    const prev = prevRows[0];
    if (prev?.checkInAt) {
      const elapsedMs = Date.now() - new Date(prev.checkInAt).getTime();
      if (Number.isFinite(elapsedMs) && elapsedMs >= 0 && elapsedMs <= 18 * 60 * 60 * 1000) {
        return yesterday;
      }
    }
    return today;
  }

  async activeLogicFor(companyId: string, userId: string) {
    const workDate = await this.resolveActiveWorkDate(companyId, userId);
    return this.logicFor(companyId, userId, workDate);
  }

  async clock(userId: string, companyId: string, input: { flag: string; workMode?: WorkMode; note?: string | null; photoUrl?: string | null }) {
    const flag = input.flag.trim().toLowerCase();
    const activeDate = await this.resolveActiveWorkDate(companyId, userId);
    const current = await this.logicFor(companyId, userId, activeDate);
    if (flag === 'clock-in') {
      if (current.logic.blocked) throw new BadRequestException(current.logic.blockedReason || 'Clock in is not allowed today.');
      const saved = await this.checkIn(userId, companyId, input);
      return { message: 'Clock in saved.', flag: 'clock-in' as const, action: 'clock-in' as const, ...saved };
    }
    if (flag === 'clock-out') {
      const saved = await this.checkOut(userId, companyId, input);
      return { message: 'Clock out saved.', flag: 'clock-out' as const, action: 'clock-out' as const, ...saved };
    }
    if (flag === 'break-in') {
      if (current.logic.blocked) throw new BadRequestException(current.logic.blockedReason || 'Break is not allowed.');
      const saved = await this.startBreak(userId, companyId, input);
      return { message: 'Break started.', flag: 'break-in' as const, action: 'break-in' as const, ...saved };
    }
    if (flag === 'break-out') {
      const saved = await this.endBreak(userId, companyId, input);
      return { message: 'Break ended.', flag: 'break-out' as const, action: 'break-out' as const, ...saved };
    }
    throw new BadRequestException('flag must be clock-in, clock-out, break-in, or break-out.');
  }

  async checkOut(userId: string, companyId: string, input: { note?: string | null; photoUrl?: string | null }) {
    const workDate = await this.resolveActiveWorkDate(companyId, userId);
    const settings = await this.getSettings(companyId);
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query<AttendanceRow[]>(
        'SELECT id, status, statusLocked FROM attendance WHERE companyId = ? AND userId = ? AND workDate = ? LIMIT 1 FOR UPDATE',
        [companyId, userId, workDate],
      );
      const attendanceId = rows[0]?.id;
      if (!attendanceId) throw new BadRequestException('Clock in before clock out.');
      if (rows[0].statusLocked && LOCKED_STATUSES.includes(rows[0].status)) {
        throw new BadRequestException(lockedDayMessage(rows[0].status));
      }
      const punches = await this.punchRows(conn, attendanceId);
      const lastType = punches.at(-1)?.type;
      if (punches.some((punch) => punch.type === 'OUT')) {
        throw new BadRequestException('Clock out is allowed only once today.');
      }
      if (lastType === 'BREAK_START') throw new BadRequestException('End the break before clock out.');
      if (lastType !== 'IN' && lastType !== 'BREAK_END') throw new BadRequestException('Clock in before clock out.');
      await this.insertPunch(conn, { attendanceId, companyId, userId, workDate, type: 'OUT', punchedAt: new Date(), photoUrl: input.photoUrl || null });
      await this.recalculate(conn, attendanceId, settings, { note: input.note });
      await conn.commit();
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      conn.release();
    }
    return this.logicFor(companyId, userId, workDate);
  }

  async startBreak(userId: string, companyId: string, input: { note?: string | null }) {
    return this.addBreakPunch(userId, companyId, 'BREAK_START', input.note, (lastType) => {
      if (!lastType) throw new BadRequestException('Clock in before starting a break.');
      if (lastType === 'BREAK_START') throw new BadRequestException('You are already on a break.');
      if (lastType !== 'IN' && lastType !== 'BREAK_END') throw new BadRequestException('Clock in before starting a break.');
    });
  }

  async endBreak(userId: string, companyId: string, input: { note?: string | null }) {
    return this.addBreakPunch(userId, companyId, 'BREAK_END', input.note, (lastType) => {
      if (lastType !== 'BREAK_START') throw new BadRequestException('Start a break before ending it.');
    });
  }

  async findPage(input: {
    companyId: string;
    userId?: string;
    departmentId?: string;
    date?: string;
    startDate?: string;
    endDate?: string;
    month?: number;
    year?: number;
    status?: string;
    roles?: string[];
    page: number;
    limit: number;
  }) {
    const where = ['a.companyId = ?'];
    const params: Array<string | number> = [input.companyId];
    if (input.userId) {
      where.push('a.userId = ?');
      params.push(input.userId);
    }
    if (input.departmentId) {
      const column = await this.userDepartmentColumn();
      if (!column) where.push('1 = 0');
      else {
        where.push(`u.\`${column}\` = ?`);
        params.push(input.departmentId);
      }
    }
    if (input.date) {
      where.push('a.workDate = ?');
      params.push(input.date);
    }
    if (input.startDate) {
      where.push('a.workDate >= ?');
      params.push(input.startDate);
    }
    if (input.endDate) {
      where.push('a.workDate <= ?');
      params.push(input.endDate);
    }
    if (input.month && input.year) {
      const bounds = monthBounds(input.year, input.month);
      where.push('a.workDate BETWEEN ? AND ?');
      params.push(bounds.start, bounds.end);
    }
    if (input.status) {
      where.push('a.status = ?');
      params.push(input.status);
    }
    if (input.roles?.length) {
      where.push(`u.role IN (${input.roles.map(() => '?').join(',')})`);
      params.push(...input.roles);
    }
    const clause = `WHERE ${where.join(' AND ')}`;
    const [countRows] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM attendance a LEFT JOIN users u ON u.id = a.userId ${clause}`,
      params,
    );
    const total = Number(countRows[0]?.total || 0);
    const offset = (input.page - 1) * input.limit;
    const [rows] = await db.query<AttendanceRow[]>(
      `${ATTENDANCE_SELECT} ${clause} ORDER BY a.workDate DESC, a.updatedAt DESC LIMIT ? OFFSET ?`,
      [...params, input.limit, offset],
    );
    const data = rows.map(toAttendance);
    const ids = data.map((row) => row.id);
    const grouped = new Map<string, AttendancePunch[]>();
    if (ids.length) {
      const [punchRows] = await db.query<PunchRow[]>(
        `SELECT id, attendanceId, type, punchedAt, photoUrl FROM attendance_punches WHERE attendanceId IN (${ids.map(() => '?').join(',')}) ORDER BY punchedAt ASC, createdAt ASC`,
        ids,
      );
      for (const punch of punchRows.map(toPunch)) {
        const list = grouped.get(punch.attendanceId) || [];
        list.push(punch);
        grouped.set(punch.attendanceId, list);
      }
    }
    return {
      data: data.map((row) => ({ ...row, punches: grouped.get(row.id) || [] })),
      page: input.page,
      limit: input.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / input.limit)),
    };
  }

  async findOne(id: string) {
    const [rows] = await db.query<AttendanceRow[]>(`${ATTENDANCE_SELECT} WHERE a.id = ? LIMIT 1`, [id]);
    if (!rows[0]) throw new NotFoundException('Attendance not found.');
    return toAttendance(rows[0]);
  }

  async punches(attendanceId: string): Promise<AttendancePunch[]> {
    const [rows] = await db.query<PunchRow[]>(
      'SELECT id, attendanceId, type, punchedAt, photoUrl FROM attendance_punches WHERE attendanceId = ? ORDER BY punchedAt ASC, createdAt ASC',
      [attendanceId],
    );
    return rows.map(toPunch);
  }

  async audits(attendanceId: string): Promise<AttendanceAudit[]> {
    const [rows] = await db.query<AuditRow[]>(
      `SELECT d.id, d.attendanceId, d.actorId,
        TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS actorName,
        d.action, d.reason, d.beforeJson, d.afterJson, d.createdAt
       FROM attendance_audits d
       LEFT JOIN users u ON u.id = d.actorId
       WHERE d.attendanceId = ?
       ORDER BY d.createdAt DESC
       LIMIT 20`,
      [attendanceId],
    );
    return rows.map((row) => ({
      id: row.id,
      attendanceId: row.attendanceId,
      actorId: row.actorId,
      actorName: row.actorName?.trim() || null,
      action: row.action,
      reason: row.reason,
      before: parseJson(row.beforeJson),
      after: parseJson(row.afterJson),
      createdAt: new Date(row.createdAt).toISOString(),
    }));
  }

  async detail(id: string) {
    const attendance = await this.findOne(id);
    const [punches, audits, view] = await Promise.all([
      this.punches(id),
      this.audits(id),
      this.logicFor(attendance.companyId, attendance.userId, attendance.workDate),
    ]);
    return { attendance, punches, logic: view.logic, audits };
  }

  async logicFor(companyId: string, userId: string, workDate: string) {
    const settings = await this.getSettings(companyId);
    const [holidayName, onLeave, attendance] = await Promise.all([
      this.holidayName(companyId, workDate),
      this.onApprovedLeave(companyId, userId, workDate),
      this.findDay(companyId, userId, workDate),
    ]);
    const punches = attendance ? await this.punches(attendance.id) : [];
    const computed = computeDay({
      workDate,
      shiftStart: settings.shiftStart,
      shiftEnd: settings.shiftEnd,
      graceMinutes: settings.graceMinutes,
      punches: punches.map((punch) => ({ type: punch.type, at: new Date(punch.punchedAt) })),
      workMode: attendance?.workMode || 'Office',
      holidayName,
      weeklyOff: settings.weeklyOffs.includes(weekdayIndex(workDate)),
      onLeave,
      lockedStatus: attendance?.statusLocked ? attendance.status : null,
    });
    const logic: AttendanceLogic = {
      next: computed.next,
      shiftStart: settings.shiftStart,
      shiftEnd: settings.shiftEnd,
      graceMinutes: settings.graceMinutes,
      weeklyOff: settings.weeklyOffs.includes(weekdayIndex(workDate)),
      holiday: holidayName,
      onLeave,
      totalMinutes: computed.totalMinutes,
      totalHours: computed.totalHours,
      lateMinutes: computed.lateMinutes,
      earlyMinutes: computed.earlyMinutes,
      overtimeMinutes: computed.overtimeMinutes,
      breakMinutes: computed.breakMinutes,
      onBreak: computed.onBreak,
      missingPunch: computed.missingPunch,
      status: computed.status,
      blocked: computed.blocked,
      blockedReason: computed.blockedReason,
      clockAction: computed.blocked || computed.onBreak ? null : computed.next === 'check-in' ? 'in' : 'out',
      breakAction: computed.blocked ? null : computed.onBreak ? 'out' : computed.next === 'check-out' ? 'in' : null,
    };
    return { date: workDate, employeeId: userId, attendance, punches, logic };
  }

  async update(
    id: string,
    actorId: string,
    input: { status?: AttendanceStatus; workMode?: WorkMode; note?: string | null; reason?: string | null },
  ) {
    const current = await this.detail(id);
    const status = input.status || current.attendance.status;
    const lock = input.status ? 1 : current.attendance.statusLocked ? 1 : 0;
    await db.query(
      'UPDATE attendance SET status = ?, statusLocked = ?, workMode = ?, note = ?, updatedAt = ? WHERE id = ?',
      [
        status,
        lock,
        input.workMode || current.attendance.workMode,
        input.note === undefined ? current.attendance.note : input.note,
        new Date(),
        id,
      ],
    );
    const saved = await this.detail(id);
    await this.writeAudit(current.attendance, actorId, 'update', input.reason || null, current, saved);
    return saved;
  }

  async correct(
    id: string,
    actorId: string,
    input: { reason: string; status?: AttendanceStatus; workMode?: WorkMode; note?: string | null; punches?: PunchPoint[] },
  ) {
    const current = await this.detail(id);
    const settings = await this.getSettings(current.attendance.companyId);
    const locked = input.status && LOCKED_STATUSES.includes(input.status) ? input.status : null;
    if (input.punches) {
      const sequenceError = punchSequenceError(input.punches, current.attendance.workDate);
      if (sequenceError) throw new BadRequestException(sequenceError);
    }
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      if (locked) {
        await conn.query('DELETE FROM attendance_punches WHERE attendanceId = ?', [id]);
        await conn.query(
          `UPDATE attendance SET status = ?, statusLocked = 1, workMode = ?, note = ?,
            checkInAt = NULL, checkOutAt = NULL, totalMinutes = 0, lateMinutes = 0, earlyMinutes = 0,
            overtimeMinutes = 0, missingPunch = 0, updatedAt = ? WHERE id = ?`,
          [locked, input.workMode || current.attendance.workMode, input.note === undefined ? current.attendance.note : input.note, new Date(), id],
        );
      } else if (input.punches) {
        await conn.query('DELETE FROM attendance_punches WHERE attendanceId = ?', [id]);
        for (const punch of input.punches) {
          await this.insertPunch(conn, {
            attendanceId: id,
            companyId: current.attendance.companyId,
            userId: current.attendance.userId,
            workDate: current.attendance.workDate,
            type: punch.type,
            punchedAt: punch.at,
          });
        }
        await conn.query('UPDATE attendance SET statusLocked = ? WHERE id = ?', [input.status ? 1 : 0, id]);
        await this.recalculate(conn, id, settings, {
          workMode: input.workMode,
          note: input.note,
          forceStatus: input.status || null,
        });
      } else if (input.status || input.workMode || input.note !== undefined) {
        await conn.query(
          'UPDATE attendance SET status = ?, statusLocked = 1, workMode = ?, note = ?, updatedAt = ? WHERE id = ?',
          [
            input.status || current.attendance.status,
            input.workMode || current.attendance.workMode,
            input.note === undefined ? current.attendance.note : input.note,
            new Date(),
            id,
          ],
        );
      }
      await conn.commit();
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      conn.release();
    }
    const saved = await this.detail(id);
    await this.writeAudit(current.attendance, actorId, 'correction', input.reason, current, saved);
    return saved;
  }

  async calendar(input: { companyId: string; year: number; month: number; userId?: string; roles?: string[] }) {
    const bounds = monthBounds(input.year, input.month);
    const today = indiaToday();
    const settings = await this.getSettings(input.companyId);
    const holidays = await this.listHolidays(input.companyId, input.year);
    const holidayMap = new Map<string, string>();
    for (const holiday of holidays) {
      const prev = holidayMap.get(holiday.date);
      holidayMap.set(holiday.date, prev ? `${prev}, ${holiday.name}` : holiday.name);
    }
    if (input.userId) {
      const joinedOn = await this.joinedOn(input.companyId, input.userId);
      const rows = await this.rowsInMonth(input.companyId, input.year, input.month, input.userId);
      const byDate = new Map(rows.map((row) => [row.workDate, row]));
      const leaves = await this.leaveSpans(input.companyId, bounds.start, bounds.end);
      const days = [];
      for (let day = 1; day <= bounds.days; day += 1) {
        const date = `${bounds.start.slice(0, 8)}${String(day).padStart(2, '0')}`;
        const beforeJoining = Boolean(joinedOn && date < joinedOn);
        const row = byDate.get(date) || null;
        const holidayName = holidayMap.get(date) || null;
        const weeklyOff = settings.weeklyOffs.includes(weekdayIndex(date));
        const cover = beforeJoining ? null : leaveCover(leaves, input.userId, date);
        days.push({
          date,
          beforeJoining,
          leavePortion: cover,
          status: beforeJoining
            ? null
            : row?.status || (holidayName ? 'Holiday' : weeklyOff ? 'Weekly Off' : cover === 'Full Day' ? 'Leave' : cover ? 'Half Day' : date < today ? 'Absent' : null),
          attendanceId: beforeJoining ? null : row?.id || null,
          checkInAt: beforeJoining ? null : row?.checkInAt || null,
          checkOutAt: beforeJoining ? null : row?.checkOutAt || null,
          totalMinutes: beforeJoining ? 0 : row?.totalMinutes || 0,
          totalHours: beforeJoining ? '0:00' : row?.totalHours || '0:00',
          lateMinutes: beforeJoining ? 0 : row?.lateMinutes || 0,
          earlyMinutes: beforeJoining ? 0 : row?.earlyMinutes || 0,
          overtimeMinutes: beforeJoining ? 0 : row?.overtimeMinutes || 0,
          missingPunch: beforeJoining ? false : row?.missingPunch || false,
          punchCount: beforeJoining ? 0 : row?.punchCount || 0,
          holidayName: beforeJoining ? null : holidayName,
        });
      }
      return { month: input.month, year: input.year, employeeId: input.userId, joinedOn, days };
    }

    const roleSql = input.roles?.length ? ` AND role IN (${input.roles.map(() => '?').join(',')})` : '';
    const [userRows] = await db.query<RowDataPacket[]>(
      `SELECT id, DATE_FORMAT(createdAt, '%Y-%m-%d') AS joinedOn FROM users WHERE companyId = ? AND status = 'Active'${roleSql}`,
      [input.companyId, ...(input.roles || [])],
    );
    const userIds = userRows.map((row) => String(row.id));
    const joinedOnByUser = new Map(userRows.map((row) => [String(row.id), String(row.joinedOn || '').slice(0, 10)]));
    const allRows = await this.rowsInMonth(input.companyId, input.year, input.month, undefined, input.roles);
    const leaves = await this.leaveSpans(input.companyId, bounds.start, bounds.end);
    const days = [];
    for (let day = 1; day <= bounds.days; day += 1) {
      const date = `${bounds.start.slice(0, 8)}${String(day).padStart(2, '0')}`;
      const counts = emptyCounts();
      const seen = new Set<string>();
      for (const row of allRows.filter((item) => item.workDate === date)) {
        counts[row.status] += 1;
        seen.add(row.userId);
      }
      const holidayName = holidayMap.get(date) || null;
      const weeklyOff = settings.weeklyOffs.includes(weekdayIndex(date));
      for (const userId of userIds) {
        if (seen.has(userId)) continue;
        const joinedOn = joinedOnByUser.get(userId);
        if (joinedOn && date < joinedOn) continue;
        if (holidayName) counts.Holiday += 1;
        else if (weeklyOff) counts['Weekly Off'] += 1;
        else if (leaveCover(leaves, userId, date) === 'Full Day') counts.Leave += 1;
        else if (leaveCover(leaves, userId, date)) counts['Half Day'] += 1;
        else if (date < today) counts.Absent += 1;
      }
      days.push({ date, holidayName, ...counts });
    }
    return { month: input.month, year: input.year, companyId: input.companyId, days };
  }

  async summary(input: { companyId: string; year: number; month: number; userId?: string; roles?: string[] }) {
    const calendar = await this.calendar(input);
    const counts = emptyCounts();
    let totalMinutes = 0;
    let lateMinutes = 0;
    let earlyMinutes = 0;
    let overtimeMinutes = 0;
    let missingPunchDays = 0;
    if (input.userId) {
      const days = calendar.days as Array<{ status: AttendanceStatus | null; totalMinutes: number; lateMinutes: number; earlyMinutes: number; overtimeMinutes: number; missingPunch: boolean }>;
      for (const day of days) {
        if (day.status) counts[day.status] += 1;
        totalMinutes += day.totalMinutes;
        lateMinutes += day.lateMinutes;
        earlyMinutes += day.earlyMinutes;
        overtimeMinutes += day.overtimeMinutes;
        if (day.missingPunch) missingPunchDays += 1;
      }
    } else {
      for (const day of calendar.days as Array<Record<string, number | string | null>>) {
        for (const status of ATTENDANCE_STATUSES) counts[status] += Number(day[status] || 0);
      }
      const bounds = monthBounds(input.year, input.month);
      const roleSql = input.roles?.length ? ` AND u.role IN (${input.roles.map(() => '?').join(',')})` : '';
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT COALESCE(SUM(a.totalMinutes), 0) AS totalMinutes, COALESCE(SUM(a.lateMinutes), 0) AS lateMinutes,
          COALESCE(SUM(a.earlyMinutes), 0) AS earlyMinutes, COALESCE(SUM(a.overtimeMinutes), 0) AS overtimeMinutes,
          COALESCE(SUM(a.missingPunch), 0) AS missingPunchDays
         FROM attendance a
         JOIN users u ON u.id = a.userId
         WHERE a.companyId = ? AND a.workDate BETWEEN ? AND ?${roleSql}`,
        [input.companyId, bounds.start, bounds.end, ...(input.roles || [])],
      );
      totalMinutes = Number(rows[0]?.totalMinutes || 0);
      lateMinutes = Number(rows[0]?.lateMinutes || 0);
      earlyMinutes = Number(rows[0]?.earlyMinutes || 0);
      overtimeMinutes = Number(rows[0]?.overtimeMinutes || 0);
      missingPunchDays = Number(rows[0]?.missingPunchDays || 0);
    }
    const bounds = monthBounds(input.year, input.month);
    return {
      companyId: input.companyId,
      employeeId: input.userId || null,
      month: input.month,
      year: input.year,
      startDate: bounds.start,
      endDate: bounds.end,
      counts,
      totalMinutes,
      totalHours: formatHours(totalMinutes),
      lateMinutes,
      earlyMinutes,
      overtimeMinutes,
      missingPunchDays,
    };
  }

  private async rowsInMonth(companyId: string, year: number, month: number, userId?: string, roles?: string[]) {
    const rows: AttendanceRecord[] = [];
    let page = 1;
    let totalPages = 1;
    do {
      const batch = await this.findPage({ companyId, userId, roles, month, year, page, limit: 200 });
      rows.push(...batch.data);
      totalPages = batch.totalPages;
      page += 1;
    } while (page <= totalPages);
    return rows;
  }

  private async addBreakPunch(
    userId: string,
    companyId: string,
    type: 'BREAK_START' | 'BREAK_END',
    note: string | null | undefined,
    assertLast: (lastType: string | undefined) => void,
  ) {
    const workDate = await this.resolveActiveWorkDate(companyId, userId);
    const settings = await this.getSettings(companyId);
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT id, status, statusLocked FROM attendance WHERE companyId = ? AND userId = ? AND workDate = ? LIMIT 1 FOR UPDATE',
        [companyId, userId, workDate],
      );
      const attendanceId = rows[0] ? String(rows[0].id) : '';
      if (!attendanceId) throw new BadRequestException('Clock in before starting a break.');
      if (rows[0].statusLocked && LOCKED_STATUSES.includes(rows[0].status)) {
        throw new BadRequestException(lockedDayMessage(rows[0].status));
      }
      const punches = await this.punchRows(conn, attendanceId);
      assertLast(punches.at(-1)?.type);
      await this.insertPunch(conn, { attendanceId, companyId, userId, workDate, type, punchedAt: new Date() });
      await this.recalculate(conn, attendanceId, settings, { note });
      await conn.commit();
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      conn.release();
    }
    return this.logicFor(companyId, userId, workDate);
  }

  private async findDay(companyId: string, userId: string, workDate: string) {
    const [rows] = await db.query<AttendanceRow[]>(
      `${ATTENDANCE_SELECT} WHERE a.companyId = ? AND a.userId = ? AND a.workDate = ? LIMIT 1`,
      [companyId, userId, workDate],
    );
    return rows[0] ? toAttendance(rows[0]) : null;
  }

  private async assertPunchAllowed(companyId: string, userId: string, workDate: string) {
    const settings = await this.getSettings(companyId);
    if (settings.weeklyOffs.includes(weekdayIndex(workDate))) {
      throw new BadRequestException('This date is a weekly off.');
    }
    const holiday = await this.holidayName(companyId, workDate);
    if (holiday) throw new BadRequestException(`${holiday} is a holiday. Clock in is not allowed today.`);
    if (await this.onApprovedLeave(companyId, userId, workDate)) {
      throw new BadRequestException('You are on approved leave today. Clock in is not allowed.');
    }
  }

  private async joinedOn(companyId: string, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(createdAt, '%Y-%m-%d') AS joinedOn FROM users WHERE id = ? AND companyId = ? LIMIT 1`,
      [userId, companyId],
    );
    return rows[0]?.joinedOn ? String(rows[0].joinedOn).slice(0, 10) : null;
  }

  private async holidayName(companyId: string, workDate: string) {
    const [rows] = await db.query<HolidayRow[]>(
      'SELECT name FROM holidays WHERE companyId = ? AND LEFT(holidayDate, 10) = ? ORDER BY createdAt ASC',
      [companyId, workDate],
    );
    return rows.length ? rows.map((row) => row.name).join(', ') : null;
  }

  private async onApprovedLeave(companyId: string, userId: string, workDate: string) {
    const spans = await this.leaveSpans(companyId, workDate, workDate);
    if (leaveCover(spans, userId, workDate)) return true;
    try {
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT id FROM leave_requests
         WHERE companyId = ? AND userId = ? AND status = 'Approved' AND startDate <= ? AND endDate >= ?
         LIMIT 1`,
        [companyId, userId, workDate, workDate],
      );
      return Boolean(rows[0]);
    } catch (error: any) {
      if (error?.code === 'ER_NO_SUCH_TABLE' || error?.code === 'ER_BAD_FIELD_ERROR') return false;
      throw error;
    }
  }

  private async leaveSpans(companyId: string, start: string, end: string) {
    try {
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT l.userId, DATE_FORMAT(d.workDate, '%Y-%m-%d') AS workDate, d.dayPortion AS \`portion\`
         FROM leave_days d
         JOIN leave_requests l ON l.id = d.leaveId
         WHERE l.companyId = ? AND l.status = 'Approved' AND d.workDate BETWEEN ? AND ?`,
        [companyId, start, end],
      );
      return rows.map((row) => ({
        userId: String(row.userId),
        date: String(row.workDate),
        portion: String(row.portion),
      }));
    } catch (error: any) {
      if (error?.code === 'ER_NO_SUCH_TABLE' || error?.code === 'ER_BAD_FIELD_ERROR') return [];
      throw error;
    }
  }

  private async lockOrCreate(conn: PoolConnection, input: { companyId: string; userId: string; workDate: string; workMode: WorkMode }) {
    const [rows] = await conn.query<RowDataPacket[]>(
      'SELECT id FROM attendance WHERE companyId = ? AND userId = ? AND workDate = ? LIMIT 1 FOR UPDATE',
      [input.companyId, input.userId, input.workDate],
    );
    if (rows[0]?.id) return String(rows[0].id);
    const id = crypto.randomUUID();
    const now = new Date();
    try {
      await conn.query(
        `INSERT INTO attendance
          (id, companyId, userId, workDate, status, statusLocked, workMode, totalMinutes, lateMinutes, earlyMinutes, overtimeMinutes, missingPunch, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, 'Present', 0, ?, 0, 0, 0, 0, 0, ?, ?)`,
        [id, input.companyId, input.userId, input.workDate, input.workMode, now, now],
      );
      return id;
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_ENTRY') throw error;
      const [again] = await conn.query<RowDataPacket[]>(
        'SELECT id FROM attendance WHERE companyId = ? AND userId = ? AND workDate = ? LIMIT 1 FOR UPDATE',
        [input.companyId, input.userId, input.workDate],
      );
      if (!again[0]?.id) throw error;
      return String(again[0].id);
    }
  }

  private async mustRow(conn: PoolConnection, id: string) {
    const [rows] = await conn.query<RowDataPacket[]>(
      'SELECT id, status, statusLocked, workMode, note FROM attendance WHERE id = ? LIMIT 1',
      [id],
    );
    if (!rows[0]) throw new NotFoundException('Attendance not found.');
    return rows[0] as { id: string; status: AttendanceStatus; statusLocked: number; workMode: WorkMode; note: string | null };
  }

  private async punchRows(conn: PoolConnection, attendanceId: string) {
    const [rows] = await conn.query<PunchRow[]>(
      'SELECT id, attendanceId, type, punchedAt, photoUrl FROM attendance_punches WHERE attendanceId = ? ORDER BY punchedAt ASC, createdAt ASC',
      [attendanceId],
    );
    return rows;
  }

  private async insertPunch(
    conn: PoolConnection,
    input: { attendanceId: string; companyId: string; userId: string; workDate: string; type: PunchType; punchedAt: Date; photoUrl?: string | null },
  ) {
    await conn.query(
      `INSERT INTO attendance_punches (id, attendanceId, companyId, userId, workDate, type, punchedAt, photoUrl, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), input.attendanceId, input.companyId, input.userId, input.workDate, input.type, input.punchedAt, input.photoUrl || null, new Date()],
    );
  }

  private async recalculate(
    conn: PoolConnection,
    attendanceId: string,
    settings: AttendanceSettings,
    patch: { workMode?: WorkMode; note?: string | null; forceStatus?: AttendanceStatus | null },
  ) {
    const row = await this.mustRow(conn, attendanceId);
    const [meta] = await conn.query<RowDataPacket[]>('SELECT companyId, userId, workDate FROM attendance WHERE id = ? LIMIT 1', [attendanceId]);
    const punches = await this.punchRows(conn, attendanceId);
    const workDate = String(meta[0].workDate);
    const computed = computeDay({
      workDate,
      shiftStart: settings.shiftStart,
      shiftEnd: settings.shiftEnd,
      graceMinutes: settings.graceMinutes,
      punches: punches.map((punch) => ({ type: punch.type, at: new Date(punch.punchedAt) })),
      workMode: patch.workMode || row.workMode,
      lockedStatus: patch.forceStatus || (row.statusLocked ? row.status : null),
    });
    const status = computed.status || row.status;
    await conn.query(
      `UPDATE attendance SET status = ?, workMode = ?, note = ?, checkInAt = ?, checkOutAt = ?,
        totalMinutes = ?, lateMinutes = ?, earlyMinutes = ?, overtimeMinutes = ?, missingPunch = ?, updatedAt = ?
       WHERE id = ?`,
      [
        status,
        patch.workMode || row.workMode,
        patch.note === undefined ? row.note : patch.note,
        computed.checkInAt,
        computed.checkOutAt,
        computed.totalMinutes,
        computed.lateMinutes,
        computed.earlyMinutes,
        computed.overtimeMinutes,
        computed.missingPunch ? 1 : 0,
        new Date(),
        attendanceId,
      ],
    );
  }

  private async writeAudit(
    attendance: AttendanceRecord,
    actorId: string,
    action: 'update' | 'correction',
    reason: string | null,
    before: unknown,
    after: unknown,
  ) {
    await db.query(
      `INSERT INTO attendance_audits (id, attendanceId, companyId, actorId, action, reason, beforeJson, afterJson, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), attendance.id, attendance.companyId, actorId, action, reason, JSON.stringify(before), JSON.stringify(after), new Date()],
    );
  }

  private async userDepartmentColumn() {
    if (this.departmentColumn !== undefined) return this.departmentColumn;
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME IN ('departmentId', 'department_id')
       LIMIT 1`,
    );
    const name = rows[0]?.name ? String(rows[0].name) : null;
    this.departmentColumn = name === 'departmentId' || name === 'department_id' ? name : null;
    return this.departmentColumn;
  }
}

function lockedDayMessage(status: string) {
  if (status === 'Leave') return 'You are on approved leave today. Clock in is not allowed.';
  if (status === 'Holiday') return 'Today is a holiday. Clock in is not allowed.';
  return 'Today is a weekly off. Clock in is not allowed.';
}

function leaveCover(leaves: Array<{ userId: string; date: string; portion: string }>, userId: string | undefined, date: string) {
  const matched = leaves.filter((leave) => leave.userId === userId && leave.date === date);
  if (!matched.length) return null;
  if (matched.some((leave) => leave.portion === 'Full Day')) return 'Full Day';
  if (matched.some((leave) => leave.portion === 'First Half') && matched.some((leave) => leave.portion === 'Second Half')) return 'Full Day';
  return matched[0].portion;
}

function emptyCounts(): Record<AttendanceStatus, number> {
  return {
    Present: 0,
    Absent: 0,
    'Half Day': 0,
    Late: 0,
    'Early Leave': 0,
    Leave: 0,
    Holiday: 0,
    'Weekly Off': 0,
    'Work From Home': 0,
  };
}

function parseJson(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function dateText(value: unknown) {
  if (typeof value === 'string') return value.slice(0, 10);
  if (value instanceof Date) {
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${value.getFullYear()}-${month}-${day}`;
  }
  return '';
}

export function assertClockTime(value: string) {
  if (!/^\d{2}:\d{2}$/.test(value)) throw new BadRequestException('Time must be HH:mm.');
  const [hours, minutes] = value.split(':').map(Number);
  if (hours > 23 || minutes > 59) throw new BadRequestException('Time must be HH:mm.');
  return value;
}

export function shiftMinutes(start: string, end: string) {
  return minutesBetween(zonedDateTime('2026-01-01', start), zonedDateTime('2026-01-01', end));
}

function shiftDateDays(workDate: string, deltaDays: number): string {
  const [y, m, d] = workDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}
