import type { RowDataPacket } from 'mysql2';
import { db } from '../../config/database.js';
import type { AiToolDefinition } from '../ai.model.js';
import { assertCanViewEmployee, canManageUsers, isAdminOrHrRole, isManagerRole, requireCompanyId } from '../ai.permissions.js';
import { MAX_TOOL_ROWS } from '../ai.validation.js';

export function buildEmployeeTools(): AiToolDefinition[] {
  return [
    {
      name: 'get_my_profile',
      description: 'Get the authenticated user profile, role, department, designation, and shift info.',
      parameters: { type: 'object', properties: {} },
      isPermitted: () => true,
      execute: async (ctx) => {
        const [rows] = await db.query<RowDataPacket[]>(
          `SELECT u.id, u.firstName, u.lastName, u.email, u.role, u.status, u.phone, u.createdAt AS joinedOn,
                  d.name AS departmentName, c.name AS companyName
           FROM users u
           LEFT JOIN departments d ON d.id = u.departmentId
           LEFT JOIN companies c ON c.id = u.companyId
           WHERE u.id = ? AND u.deletedAt IS NULL LIMIT 1`,
          [ctx.actor.id],
        );
        return rows[0] || null;
      },
    },
    {
      name: 'get_employee_details',
      description: 'Get details of a specific employee by name, email, or userId (subject to role permissions).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Employee name, email, or ID' },
        },
        required: ['query'],
      },
      isPermitted: (ctx) => isAdminOrHrRole(ctx.roleUpper) || isManagerRole(ctx.roleUpper) || canManageUsers(ctx),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const q = String(args.query || '').trim();
        const like = `%${q}%`;
        const [rows] = await db.query<RowDataPacket[]>(
          `SELECT u.id, u.firstName, u.lastName, u.email, u.role, u.status, u.phone, u.createdAt AS joinedOn, d.name AS departmentName
           FROM users u
           LEFT JOIN departments d ON d.id = u.departmentId
           WHERE u.companyId = ? AND u.deletedAt IS NULL
             AND (u.id = ? OR u.email LIKE ? OR CONCAT(IFNULL(u.firstName,''), ' ', IFNULL(u.lastName,'')) LIKE ?)
           LIMIT 5`,
          [companyId, q, like, like],
        );
        const allowed = rows.filter((r) => {
          try {
            assertCanViewEmployee(ctx, String(r.id));
            return true;
          } catch {
            return false;
          }
        });
        return { count: allowed.length, employees: allowed };
      },
    },
    {
      name: 'get_company_employees',
      description: 'List employees, HR, managers, or supervisors in the company (or assigned team for managers).',
      parameters: {
        type: 'object',
        properties: {
          department: { type: 'string', description: 'Optional department name filter' },
          status: { type: 'string', description: 'Optional status filter (Active, Inactive)' },
          role: { type: 'string', description: 'Optional role filter (e.g. HR, MANAGER, SUPERVISOR, EMPLOYEE)' },
        },
      },
      isPermitted: (ctx) => isAdminOrHrRole(ctx.roleUpper) || isManagerRole(ctx.roleUpper) || canManageUsers(ctx),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const dept = args.department ? `%${String(args.department).trim()}%` : null;
        const status = args.status ? String(args.status).trim() : null;
        const role = args.role ? String(args.role).trim().toUpperCase() : null;
        const params: unknown[] = [companyId];
        let sql = `SELECT u.id, u.firstName, u.lastName, u.email, u.role, u.status, u.createdAt AS joinedOn, d.name AS departmentName
                   FROM users u
                   LEFT JOIN departments d ON d.id = u.departmentId
                   WHERE u.companyId = ? AND u.deletedAt IS NULL AND UPPER(u.role) NOT IN ('ADMIN', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN')`;
        if (dept) {
          sql += ' AND d.name LIKE ?';
          params.push(dept);
        }
        if (status) {
          sql += ' AND u.status = ?';
          params.push(status);
        }
        if (role) {
          sql += ' AND UPPER(u.role) = ?';
          params.push(role);
        }
        if (isManagerRole(ctx.roleUpper) && !isAdminOrHrRole(ctx.roleUpper)) {
          if (!ctx.managedTeamUserIds.length) return { count: 0, employees: [] };
          sql += ` AND u.id IN (${ctx.managedTeamUserIds.map(() => '?').join(',')})`;
          params.push(...ctx.managedTeamUserIds);
        }
        sql += ` ORDER BY u.firstName ASC LIMIT ${MAX_TOOL_ROWS}`;
        const [rows] = await db.query<RowDataPacket[]>(sql, params);
        return { count: rows.length, employees: rows };
      },
    },
    {
      name: 'get_employee_count',
      description: 'Get total active and inactive employee counts for the company.',
      parameters: { type: 'object', properties: {} },
      isPermitted: (ctx) => isAdminOrHrRole(ctx.roleUpper) || isManagerRole(ctx.roleUpper) || canManageUsers(ctx),
      execute: async (ctx) => {
        const companyId = requireCompanyId(ctx);
        const [rows] = await db.query<RowDataPacket[]>(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN status = 'Active' THEN 1 ELSE 0 END) AS active,
                  SUM(CASE WHEN status != 'Active' THEN 1 ELSE 0 END) AS inactive
           FROM users WHERE companyId = ? AND deletedAt IS NULL`,
          [companyId],
        );
        return rows[0] || { total: 0, active: 0, inactive: 0 };
      },
    },
  ];
}
