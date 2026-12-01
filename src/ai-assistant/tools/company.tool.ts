import type { RowDataPacket } from 'mysql2';
import { AttendanceService } from '../../attendance/attendance.service.js';
import { db } from '../../config/database.js';
import type { AiToolDefinition } from '../ai.model.js';
import { requireCompanyId } from '../ai.permissions.js';

export function buildCompanyTools(attendance: AttendanceService): AiToolDefinition[] {
  return [
    {
      name: 'get_department_details',
      description: 'List departments in the company with employee counts.',
      parameters: { type: 'object', properties: {} },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx) => {
        const companyId = requireCompanyId(ctx);
        const [rows] = await db.query<RowDataPacket[]>(
          `SELECT d.id, d.name, COUNT(u.id) AS employeeCount
           FROM departments d
           LEFT JOIN users u ON u.departmentId = d.id AND u.deletedAt IS NULL
           WHERE d.companyId = ?
           GROUP BY d.id, d.name
           ORDER BY d.name ASC`,
          [companyId],
        );
        return { count: rows.length, departments: rows };
      },
    },
    {
      name: 'get_shift_details',
      description: 'Get company shift timings, grace period, and weekly off configuration.',
      parameters: { type: 'object', properties: {} },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx) => {
        const companyId = requireCompanyId(ctx);
        return attendance.getSettings(companyId);
      },
    },
    {
      name: 'get_company_holidays',
      description: 'Get company holiday calendar.',
      parameters: {
        type: 'object',
        properties: {
          year: { type: 'number', description: 'Optional year, e.g. 2026' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const year = args.year ? Number(args.year) : undefined;
        const holidays = await attendance.listHolidays(companyId, year);
        return { count: holidays.length, holidays };
      },
    },
    {
      name: 'get_company_policy',
      description: 'Get company attendance, shift, and leave policy summary.',
      parameters: { type: 'object', properties: {} },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx) => {
        const companyId = requireCompanyId(ctx);
        const [settings, [leaveTypes]] = await Promise.all([
          attendance.getSettings(companyId),
          db.query<RowDataPacket[]>('SELECT name, daysPerYear FROM leave_types WHERE companyId = ?', [companyId]),
        ]);
        return { shiftSettings: settings, leaveTypes };
      },
    },
  ];
}
