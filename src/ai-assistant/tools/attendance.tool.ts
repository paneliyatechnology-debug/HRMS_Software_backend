import type { RowDataPacket } from 'mysql2';
import { AttendanceService } from '../../attendance/attendance.service.js';
import { db } from '../../config/database.js';
import type { AiToolDefinition } from '../ai.model.js';
import { assertCanViewEmployee, canManageAttendance, isAdminOrHrRole, isManagerRole, requireCompanyId } from '../ai.permissions.js';
import { MAX_TOOL_ROWS, resolveDateRange } from '../ai.validation.js';

export function buildAttendanceTools(attendance: AttendanceService): AiToolDefinition[] {
  return [
    {
      name: 'get_my_attendance',
      description: 'Get the authenticated user own attendance records, working hours, overtime, and status for a date or period.',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'e.g. today, yesterday, this week, last week, this month, last month, last 30 days' },
          startDate: { type: 'string', description: 'YYYY-MM-DD' },
          endDate: { type: 'string', description: 'YYYY-MM-DD' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange(args as any);
        const res = await attendance.findPage({
          companyId,
          userId: ctx.actor.id,
          startDate: range.startDate,
          endDate: range.endDate,
          page: 1,
          limit: MAX_TOOL_ROWS,
        });
        const items = res.data || [];
        const totalMinutes = items.reduce((s, r) => s + Number(r.totalMinutes || 0), 0);
        const overtimeMinutes = items.reduce((s, r) => s + Number(r.overtimeMinutes || 0), 0);
        const lateDays = items.filter((r) => Number(r.lateMinutes || 0) > 0 || r.status === 'Late').length;
        return {
          period: `${range.startDate} to ${range.endDate}`,
          totalDaysLogged: items.length,
          totalWorkedHours: +(totalMinutes / 60).toFixed(2),
          overtimeHours: +(overtimeMinutes / 60).toFixed(2),
          lateDays,
          records: items.map((r) => ({
            date: r.workDate,
            status: r.status,
            workMode: r.workMode,
            checkInAt: r.checkInAt,
            checkOutAt: r.checkOutAt,
            workedHours: +(Number(r.totalMinutes || 0) / 60).toFixed(2),
            overtimeMinutes: r.overtimeMinutes,
            lateMinutes: r.lateMinutes,
          })),
        };
      },
    },
    {
      name: 'get_working_hours',
      description: 'Get own working hours and overtime hours for a period.',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'today, this month, last month, etc.' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange(args as any);
        const res = await attendance.findPage({
          companyId,
          userId: ctx.actor.id,
          startDate: range.startDate,
          endDate: range.endDate,
          page: 1,
          limit: 100,
        });
        const items = res.data || [];
        const totalMinutes = items.reduce((s, r) => s + Number(r.totalMinutes || 0), 0);
        const overtimeMinutes = items.reduce((s, r) => s + Number(r.overtimeMinutes || 0), 0);
        return {
          period: `${range.startDate} to ${range.endDate}`,
          daysPresent: items.length,
          totalWorkedHours: +(totalMinutes / 60).toFixed(2),
          totalOvertimeHours: +(overtimeMinutes / 60).toFixed(2),
        };
      },
    },
    {
      name: 'get_overtime_details',
      description: 'Get own overtime days and hours (or specific employee for HR/Admin).',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'this month, last month, etc.' },
          employeeId: { type: 'string', description: 'Optional target userId (HR/Admin/Manager only)' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const targetId = args.employeeId ? String(args.employeeId) : ctx.actor.id;
        assertCanViewEmployee(ctx, targetId);
        const range = resolveDateRange(args as any);
        const res = await attendance.findPage({
          companyId,
          userId: targetId,
          startDate: range.startDate,
          endDate: range.endDate,
          page: 1,
          limit: 100,
        });
        const otDays = (res.data || []).filter((r) => Number(r.overtimeMinutes || 0) > 0);
        return {
          period: `${range.startDate} to ${range.endDate}`,
          overtimeDaysCount: otDays.length,
          totalOvertimeHours: +(otDays.reduce((s, r) => s + Number(r.overtimeMinutes || 0), 0) / 60).toFixed(2),
          days: otDays.map((r) => ({
            date: r.workDate,
            overtimeMinutes: r.overtimeMinutes,
            overtimeHours: +(Number(r.overtimeMinutes || 0) / 60).toFixed(2),
            workedHours: +(Number(r.totalMinutes || 0) / 60).toFixed(2),
          })),
        };
      },
    },
    {
      name: 'get_employee_attendance',
      description: 'Get attendance for a specific employee (HR/Admin or assigned Manager only).',
      parameters: {
        type: 'object',
        properties: {
          employeeId: { type: 'string', description: 'Target employee userId' },
          period: { type: 'string', description: 'today, this month, last month, etc.' },
          startDate: { type: 'string', description: 'YYYY-MM-DD' },
          endDate: { type: 'string', description: 'YYYY-MM-DD' },
        },
        required: ['employeeId'],
      },
      isPermitted: (ctx) => canManageAttendance(ctx) || isManagerRole(ctx.roleUpper),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const targetId = String(args.employeeId || '');
        assertCanViewEmployee(ctx, targetId);
        const range = resolveDateRange(args as any);
        const res = await attendance.findPage({
          companyId,
          userId: targetId,
          startDate: range.startDate,
          endDate: range.endDate,
          page: 1,
          limit: MAX_TOOL_ROWS,
        });
        return { period: `${range.startDate} to ${range.endDate}`, count: res.data.length, records: res.data };
      },
    },
    {
      name: 'get_company_attendance',
      description: 'Get company or team attendance records for a date range or department.',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'today, yesterday, this month, last month, etc.' },
          startDate: { type: 'string', description: 'YYYY-MM-DD' },
          endDate: { type: 'string', description: 'YYYY-MM-DD' },
          department: { type: 'string', description: 'Optional department name' },
        },
      },
      isPermitted: (ctx) => canManageAttendance(ctx) || isManagerRole(ctx.roleUpper),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange(args as any);
        const params: unknown[] = [companyId, range.startDate, range.endDate];
        let sql = `SELECT a.userId, CONCAT(IFNULL(u.firstName,''), ' ', IFNULL(u.lastName,'')) AS employeeName,
                          d.name AS departmentName, DATE_FORMAT(a.workDate, '%Y-%m-%d') AS workDate,
                          a.status, a.workMode, a.totalMinutes, a.lateMinutes, a.overtimeMinutes, a.missingPunch
                   FROM attendance a
                   INNER JOIN users u ON u.id = a.userId AND u.deletedAt IS NULL
                   LEFT JOIN departments d ON d.id = u.departmentId
                   WHERE a.companyId = ? AND a.workDate BETWEEN ? AND ?`;
        if (args.department) {
          sql += ' AND d.name LIKE ?';
          params.push(`%${String(args.department).trim()}%`);
        }
        if (isManagerRole(ctx.roleUpper) && !isAdminOrHrRole(ctx.roleUpper)) {
          sql += ` AND a.userId IN (${ctx.managedTeamUserIds.map(() => '?').join(',')})`;
          params.push(...ctx.managedTeamUserIds);
        }
        sql += ` ORDER BY a.workDate DESC, employeeName ASC LIMIT ${MAX_TOOL_ROWS}`;
        const [rows] = await db.query<RowDataPacket[]>(sql, params);
        return { period: `${range.startDate} to ${range.endDate}`, count: rows.length, records: rows };
      },
    },
    {
      name: 'get_daily_attendance_summary',
      description: 'Get summary counts of present, absent, late, and missing-checkout employees for a date (default today).',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'YYYY-MM-DD' },
          period: { type: 'string', description: 'today or yesterday' },
        },
      },
      isPermitted: (ctx) => canManageAttendance(ctx) || isManagerRole(ctx.roleUpper),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange({ ...args, period: (args.period as string) || 'today' } as any);
        const targetDate = range.startDate;
        const [users] = await db.query<RowDataPacket[]>(
          "SELECT id, CONCAT(IFNULL(firstName,''), ' ', IFNULL(lastName,'')) AS name FROM users WHERE companyId = ? AND status = 'Active' AND deletedAt IS NULL AND UPPER(role) NOT IN ('ADMIN', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN')",
          [companyId],
        );
        const scopedUsers =
          isManagerRole(ctx.roleUpper) && !isAdminOrHrRole(ctx.roleUpper)
            ? users.filter((u) => ctx.managedTeamUserIds.includes(String(u.id)))
            : users;
        const [attRows] = await db.query<RowDataPacket[]>(
          'SELECT userId, status, lateMinutes, missingPunch FROM attendance WHERE companyId = ? AND workDate = ?',
          [companyId, targetDate],
        );
        const byUser = new Map(attRows.map((r) => [String(r.userId), r]));
        const present = scopedUsers.filter((u) => byUser.has(String(u.id))).length;
        const absentUsers = scopedUsers.filter((u) => !byUser.has(String(u.id))).map((u) => String(u.name));
        const lateCount = attRows.filter((r) => Number(r.lateMinutes || 0) > 0 || r.status === 'Late').length;
        const missingCheckout = attRows.filter((r) => Boolean(r.missingPunch)).length;
        return {
          date: targetDate,
          totalEmployees: scopedUsers.length,
          presentCount: present,
          absentCount: absentUsers.length,
          absentEmployees: absentUsers.slice(0, MAX_TOOL_ROWS),
          lateCount,
          missingCheckoutCount: missingCheckout,
        };
      },
    },
    {
      name: 'get_late_employees',
      description: 'Get list of employees who arrived late during a period.',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'today, this month, last month, etc.' },
        },
      },
      isPermitted: (ctx) => canManageAttendance(ctx) || isManagerRole(ctx.roleUpper),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange(args as any);
        const params: unknown[] = [companyId, range.startDate, range.endDate];
        let sql = `SELECT a.userId, CONCAT(IFNULL(u.firstName,''), ' ', IFNULL(u.lastName,'')) AS employeeName,
                          DATE_FORMAT(a.workDate, '%Y-%m-%d') AS workDate, a.lateMinutes
                   FROM attendance a
                   INNER JOIN users u ON u.id = a.userId AND u.deletedAt IS NULL
                   WHERE a.companyId = ? AND a.workDate BETWEEN ? AND ? AND (a.lateMinutes > 0 OR a.status = 'Late')`;
        if (isManagerRole(ctx.roleUpper) && !isAdminOrHrRole(ctx.roleUpper)) {
          sql += ` AND a.userId IN (${ctx.managedTeamUserIds.map(() => '?').join(',')})`;
          params.push(...ctx.managedTeamUserIds);
        }
        sql += ` ORDER BY a.workDate DESC LIMIT ${MAX_TOOL_ROWS}`;
        const [rows] = await db.query<RowDataPacket[]>(sql, params);
        return { period: `${range.startDate} to ${range.endDate}`, count: rows.length, lateRecords: rows };
      },
    },
    {
      name: 'get_absent_employees',
      description: 'Get employees who have not marked attendance on a given date (default today).',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'YYYY-MM-DD' },
          period: { type: 'string', description: 'today or yesterday' },
        },
      },
      isPermitted: (ctx) => canManageAttendance(ctx) || isManagerRole(ctx.roleUpper),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange({ ...args, period: (args.period as string) || 'today' } as any);
        const targetDate = range.startDate;
        const [rows] = await db.query<RowDataPacket[]>(
          `SELECT u.id, CONCAT(IFNULL(u.firstName,''), ' ', IFNULL(u.lastName,'')) AS employeeName, d.name AS departmentName
           FROM users u
           LEFT JOIN departments d ON d.id = u.departmentId
           LEFT JOIN attendance a ON a.userId = u.id AND a.companyId = u.companyId AND a.workDate = ?
           WHERE u.companyId = ? AND u.status = 'Active' AND u.deletedAt IS NULL AND UPPER(u.role) NOT IN ('ADMIN', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN') AND a.id IS NULL
           ORDER BY employeeName ASC LIMIT ${MAX_TOOL_ROWS}`,
          [targetDate, companyId],
        );
        const filtered =
          isManagerRole(ctx.roleUpper) && !isAdminOrHrRole(ctx.roleUpper)
            ? rows.filter((r) => ctx.managedTeamUserIds.includes(String(r.id)))
            : rows;
        return { date: targetDate, count: filtered.length, absentEmployees: filtered };
      },
    },
    {
      name: 'get_present_employees',
      description: 'Get employees who checked in on a given date (default today), including who has not checked out yet.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'YYYY-MM-DD' },
          onlyNotCheckedOut: { type: 'boolean', description: 'True to list employees who have not checked out yet' },
        },
      },
      isPermitted: (ctx) => canManageAttendance(ctx) || isManagerRole(ctx.roleUpper),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange({ ...args, period: 'today' } as any);
        const targetDate = range.startDate;
        const params: unknown[] = [companyId, targetDate];
        let sql = `SELECT a.userId, CONCAT(IFNULL(u.firstName,''), ' ', IFNULL(u.lastName,'')) AS employeeName,
                          a.status, a.checkInAt, a.checkOutAt, a.missingPunch
                   FROM attendance a
                   INNER JOIN users u ON u.id = a.userId AND u.deletedAt IS NULL
                   WHERE a.companyId = ? AND a.workDate = ?`;
        if (args.onlyNotCheckedOut) {
          sql += ' AND a.checkInAt IS NOT NULL AND a.checkOutAt IS NULL';
        }
        if (isManagerRole(ctx.roleUpper) && !isAdminOrHrRole(ctx.roleUpper)) {
          sql += ` AND a.userId IN (${ctx.managedTeamUserIds.map(() => '?').join(',')})`;
          params.push(...ctx.managedTeamUserIds);
        }
        sql += ` LIMIT ${MAX_TOOL_ROWS}`;
        const [rows] = await db.query<RowDataPacket[]>(sql, params);
        return { date: targetDate, count: rows.length, employees: rows };
      },
    },
    {
      name: 'get_face_attendance_summary',
      description: 'Get face-clock / selfie attendance punch summary for the company.',
      parameters: {
        type: 'object',
        properties: { period: { type: 'string', description: 'today, this month, last month' } },
      },
      isPermitted: (ctx) => canManageAttendance(ctx),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange(args as any);
        const [rows] = await db.query<RowDataPacket[]>(
          `SELECT COUNT(*) AS totalPunches,
                  SUM(CASE WHEN photoUrl IS NOT NULL AND photoUrl != '' THEN 1 ELSE 0 END) AS photoVerifiedPunches
           FROM attendance_punches
           WHERE companyId = ? AND workDate BETWEEN ? AND ?`,
          [companyId, range.startDate, range.endDate],
        );
        return { period: `${range.startDate} to ${range.endDate}`, ...(rows[0] || { totalPunches: 0, photoVerifiedPunches: 0 }) };
      },
    },
  ];
}
