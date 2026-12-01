import { PayrollService } from '../../payroll/payroll.service.js';
import type { AiToolDefinition } from '../ai.model.js';
import { assertCanViewSalary, canManagePayroll, requireCompanyId } from '../ai.permissions.js';
import { MAX_TOOL_ROWS, resolveDateRange } from '../ai.validation.js';

export function buildPayrollTools(payroll: PayrollService): AiToolDefinition[] {
  return [
    {
      name: 'get_my_salary',
      description: 'Get authenticated user own salary structure and latest payroll breakdown (earnings, PF, deductions, net pay).',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'this month, last month' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId) && ctx.roleUpper !== 'SUPER_ADMIN',
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange({ ...args, period: (args.period as string) || 'last month' } as any);
        const [records, structure] = await Promise.all([
          payroll.listPayrolls(companyId, { userId: ctx.actor.id, year: range.year, month: range.month }),
          payroll.getSalaryStructure(companyId, ctx.actor.id).catch(() => null),
        ]);
        return {
          period: `${range.year}-${String(range.month).padStart(2, '0')}`,
          salaryStructure: structure
            ? {
                monthlySalary: structure.monthlySalary,
                basicSalary: structure.basicSalary,
                hra: structure.hra,
                otherAllowances: structure.otherAllowances,
                overtimeRate: structure.overtimeRate,
                workingHoursPerDay: structure.workingHoursPerDay,
              }
            : null,
          payrollRecord: records[0] || null,
        };
      },
    },
    {
      name: 'get_my_salary_slip',
      description: 'Get authenticated user own salary slip details for a month (default last month).',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'this month, last month' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId) && ctx.roleUpper !== 'SUPER_ADMIN',
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange({ ...args, period: (args.period as string) || 'last month' } as any);
        const records = await payroll.listPayrolls(companyId, { userId: ctx.actor.id, year: range.year, month: range.month });
        return records[0] || { message: `No salary slip found for ${range.year}-${String(range.month).padStart(2, '0')}.` };
      },
    },
    {
      name: 'get_pf_details',
      description: 'Get PF (Employee & Employer Provident Fund) deduction details for own salary (or company payroll for HR/Admin).',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'this month, last month' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId) && ctx.roleUpper !== 'SUPER_ADMIN',
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange({ ...args, period: (args.period as string) || 'last month' } as any);
        const records = await payroll.listPayrolls(companyId, { userId: ctx.actor.id, year: range.year, month: range.month });
        const rec = records[0];
        if (!rec) return { message: `No payroll record found for ${range.year}-${String(range.month).padStart(2, '0')}.` };
        return {
          payrollMonth: rec.payrollMonth,
          pfApplicable: rec.pfApplicable,
          pfWage: rec.pfWage,
          employeePfRate: rec.employeePfRate,
          employeePfAmount: rec.employeePfAmount,
          employerPfRate: rec.employerPfRate,
          employerPfAmount: rec.employerPfAmount,
        };
      },
    },
    {
      name: 'get_salary_deductions',
      description: 'Get itemized salary deductions (PF, Professional Tax, TDS, Advance Recovery, Loan, Other) for own payroll.',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'this month, last month' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId) && ctx.roleUpper !== 'SUPER_ADMIN',
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange({ ...args, period: (args.period as string) || 'last month' } as any);
        const records = await payroll.listPayrolls(companyId, { userId: ctx.actor.id, year: range.year, month: range.month });
        const rec = records[0];
        if (!rec) return { message: `No payroll record found for ${range.year}-${String(range.month).padStart(2, '0')}.` };
        return {
          payrollMonth: rec.payrollMonth,
          grossSalary: rec.grossSalary,
          employeePfAmount: rec.employeePfAmount,
          professionalTax: rec.professionalTax,
          tds: rec.tds,
          advanceSalaryDeduction: rec.advanceSalaryDeduction,
          loanDeduction: rec.loanDeduction,
          otherDeductions: rec.otherDeductions,
          totalDeductions: rec.totalDeductions,
          netSalary: rec.netSalary,
          unpaidLeaveDays: rec.unpaidLeaveDays,
        };
      },
    },
    {
      name: 'get_salary_allowances',
      description: 'Get salary allowances (HRA, DA, Travel, Medical, Other, Bonus, Overtime Pay) for own payroll.',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'this month, last month' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId) && ctx.roleUpper !== 'SUPER_ADMIN',
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange({ ...args, period: (args.period as string) || 'last month' } as any);
        const records = await payroll.listPayrolls(companyId, { userId: ctx.actor.id, year: range.year, month: range.month });
        const rec = records[0];
        if (!rec) return { message: `No payroll record found for ${range.year}-${String(range.month).padStart(2, '0')}.` };
        return {
          payrollMonth: rec.payrollMonth,
          earnedBasicSalary: rec.earnedBasicSalary,
          hra: rec.hra,
          da: rec.da,
          otherAllowances: rec.otherAllowances,
          travelAllowance: rec.travelAllowance,
          medicalAllowance: rec.medicalAllowance,
          overtimePay: rec.overtimePay,
          bonus: rec.bonus,
          incentives: rec.incentives,
          grossSalary: rec.grossSalary,
        };
      },
    },
    {
      name: 'get_employee_salary',
      description: 'Get salary/payroll record for a specific employee (HR/Admin with payroll.manage only).',
      parameters: {
        type: 'object',
        properties: {
          employeeId: { type: 'string', description: 'Target userId' },
          period: { type: 'string', description: 'last month, this month' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
        required: ['employeeId'],
      },
      isPermitted: (ctx) => canManagePayroll(ctx),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const targetId = String(args.employeeId || '');
        assertCanViewSalary(ctx, targetId);
        const range = resolveDateRange({ ...args, period: (args.period as string) || 'last month' } as any);
        const records = await payroll.listPayrolls(companyId, { userId: targetId, year: range.year, month: range.month });
        return records[0] || { message: 'No payroll record found for this employee in the requested period.' };
      },
    },
    {
      name: 'get_employee_salary_slip',
      description: 'Get salary slip data for a specific employee (HR/Admin with payroll.manage only).',
      parameters: {
        type: 'object',
        properties: {
          employeeId: { type: 'string', description: 'Target userId' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
        required: ['employeeId'],
      },
      isPermitted: (ctx) => canManagePayroll(ctx),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const targetId = String(args.employeeId || '');
        assertCanViewSalary(ctx, targetId);
        const range = resolveDateRange({ ...args, period: 'last month' } as any);
        const records = await payroll.listPayrolls(companyId, { userId: targetId, year: range.year, month: range.month });
        return records[0] || { message: 'No salary slip found.' };
      },
    },
    {
      name: 'get_payroll_summary',
      description: 'Get company-wide payroll summary and employee breakdown for a month (HR/Admin only).',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'this month, last month' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
      },
      isPermitted: (ctx) => canManagePayroll(ctx),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange({ ...args, period: (args.period as string) || 'last month' } as any);
        const [summary, records] = await Promise.all([
          payroll.getDashboardSummary(companyId, range.year, range.month),
          payroll.listPayrolls(companyId, { year: range.year, month: range.month }),
        ]);
        return {
          period: `${range.year}-${String(range.month).padStart(2, '0')}`,
          summary,
          records: records.slice(0, MAX_TOOL_ROWS).map((r) => ({
            userId: r.userId,
            userName: r.userName,
            presentDays: r.presentDays,
            overtimeHours: r.overtimeHours,
            grossSalary: r.grossSalary,
            employeePfAmount: r.employeePfAmount,
            totalDeductions: r.totalDeductions,
            netSalary: r.netSalary,
            status: r.status,
          })),
        };
      },
    },
  ];
}
