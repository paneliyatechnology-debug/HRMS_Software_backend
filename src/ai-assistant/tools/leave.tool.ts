import { LeaveService } from '../../leave/leave.service.js';
import type { AiToolDefinition } from '../ai.model.js';
import { assertCanViewEmployee, canManageLeaves, isAdminOrHrRole, isManagerRole, requireCompanyId } from '../ai.permissions.js';
import { MAX_TOOL_ROWS, resolveDateRange } from '../ai.validation.js';

export function buildLeaveTools(leaves: LeaveService): AiToolDefinition[] {
  return [
    {
      name: 'get_my_leave_balance',
      description: 'Get authenticated user own leave balance (total, used, remaining days per leave type).',
      parameters: {
        type: 'object',
        properties: {
          year: { type: 'number', description: 'e.g. 2026' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const year = Number(args.year) || new Date().getFullYear();
        const types = await leaves.listTypes(companyId, ctx.actor.id, year);
        return { year, leaveTypes: types };
      },
    },
    {
      name: 'get_employee_leave_balance',
      description: 'Get leave balance for a specific employee (HR/Admin or assigned Manager only).',
      parameters: {
        type: 'object',
        properties: {
          employeeId: { type: 'string', description: 'Target employee userId' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
        required: ['employeeId'],
      },
      isPermitted: (ctx) => canManageLeaves(ctx) || isManagerRole(ctx.roleUpper),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const targetId = String(args.employeeId || '');
        assertCanViewEmployee(ctx, targetId);
        const year = Number(args.year) || new Date().getFullYear();
        const types = await leaves.listTypes(companyId, targetId, year);
        return { employeeId: targetId, year, leaveTypes: types };
      },
    },
    {
      name: 'get_leave_history',
      description: 'Get own leave request history (or team/company history for Manager/HR/Admin).',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', description: 'Pending, Approved, Rejected, Cancelled' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const canSeeCompany = canManageLeaves(ctx) || isManagerRole(ctx.roleUpper);
        const res = await leaves.findPage({
          companyId,
          userId: canSeeCompany ? undefined : ctx.actor.id,
          status: args.status ? (String(args.status) as any) : undefined,
          page: 1,
          limit: MAX_TOOL_ROWS,
        });
        const rows =
          isManagerRole(ctx.roleUpper) && !isAdminOrHrRole(ctx.roleUpper)
            ? res.data.filter((r) => ctx.managedTeamUserIds.includes(String(r.userId)))
            : res.data;
        return { count: rows.length, leaves: rows };
      },
    },
    {
      name: 'get_pending_leave_requests',
      description: 'Get pending leave requests in the company or assigned team.',
      parameters: { type: 'object', properties: {} },
      isPermitted: (ctx) => canManageLeaves(ctx) || isManagerRole(ctx.roleUpper),
      execute: async (ctx) => {
        const companyId = requireCompanyId(ctx);
        const res = await leaves.findPage({
          companyId,
          status: 'Pending',
          page: 1,
          limit: MAX_TOOL_ROWS,
        });
        const rows =
          isManagerRole(ctx.roleUpper) && !isAdminOrHrRole(ctx.roleUpper)
            ? res.data.filter((r) => ctx.managedTeamUserIds.includes(String(r.userId)))
            : res.data;
        return { count: rows.length, pendingRequests: rows };
      },
    },
    {
      name: 'get_company_leave_summary',
      description: 'Get company leave summary counts by status for a period.',
      parameters: {
        type: 'object',
        properties: { period: { type: 'string', description: 'this month, last month' } },
      },
      isPermitted: (ctx) => canManageLeaves(ctx),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange(args as any);
        const res = await leaves.findPage({
          companyId,
          page: 1,
          limit: 100,
        });
        const list = (res.data || []).filter((l) => {
          const d = String(l.startDate || l.createdAt || '').slice(0, 10);
          return !d || (d >= range.startDate && d <= range.endDate);
        });
        return {
          period: `${range.startDate} to ${range.endDate}`,
          totalRequests: list.length,
          approved: list.filter((l) => l.status === 'Approved').length,
          pending: list.filter((l) => l.status === 'Pending').length,
          rejected: list.filter((l) => l.status === 'Rejected').length,
        };
      },
    },
  ];
}
