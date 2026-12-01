import type { RowDataPacket } from 'mysql2';
import { db } from '../../config/database.js';
import { LeaveService } from '../../leave/leave.service.js';
import { PayrollPdfService } from '../../payroll/payroll-pdf.service.js';
import { PayrollService } from '../../payroll/payroll.service.js';
import type { AiToolContext, AiToolDefinition } from '../ai.model.js';
import { AiReportService } from '../ai-report.service.js';
import {
  assertCanViewSalary,
  canManageAttendance,
  canManageLeaves,
  canManagePayroll,
  canManageUsers,
  isAdminOrHrRole,
  isManagerRole,
  requireCompanyId,
} from '../ai.permissions.js';
import { resolveDateRange } from '../ai.validation.js';

async function getCompanyName(companyId: string): Promise<string> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT name FROM companies WHERE id = ? LIMIT 1', [companyId]);
  return String(rows[0]?.name || 'HRMS Organization');
}

async function fetchScopedAttendanceRows(ctx: AiToolContext, companyId: string, startDate: string, endDate: string, department?: string) {
  const params: unknown[] = [companyId, startDate, endDate];
  let sql = `SELECT u.id AS userId, CONCAT(IFNULL(u.firstName,''), ' ', IFNULL(u.lastName,'')) AS employeeName,
                    IFNULL(d.name, 'General') AS departmentName,
                    DATE_FORMAT(a.workDate, '%Y-%m-%d') AS workDate,
                    a.checkInAt, a.checkOutAt, a.totalMinutes, a.overtimeMinutes, a.lateMinutes, a.status
             FROM attendance a
             INNER JOIN users u ON u.id = a.userId AND u.deletedAt IS NULL
             LEFT JOIN departments d ON d.id = u.departmentId
             WHERE a.companyId = ? AND a.workDate BETWEEN ? AND ?`;
  if (!canManageAttendance(ctx) && !isManagerRole(ctx.roleUpper)) {
    sql += ' AND a.userId = ?';
    params.push(ctx.actor.id);
  } else if (isManagerRole(ctx.roleUpper) && !isAdminOrHrRole(ctx.roleUpper)) {
    sql += ` AND a.userId IN (${ctx.managedTeamUserIds.map(() => '?').join(',')})`;
    params.push(...ctx.managedTeamUserIds);
  }
  if (department) {
    sql += ' AND d.name LIKE ?';
    params.push(`%${department.trim()}%`);
  }
  sql += ' ORDER BY a.workDate ASC, employeeName ASC LIMIT 2000';
  const [rows] = await db.query<RowDataPacket[]>(sql, params);
  return rows;
}

const fmtTime = (val: unknown) => {
  if (!val) return '—';
  const d = new Date(val as string | Date);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
};

export function buildReportTools(
  reports: AiReportService,
  payroll: PayrollService,
  payrollPdf: PayrollPdfService,
  leaves: LeaveService,
): AiToolDefinition[] {
  return [
    {
      name: 'generate_attendance_excel',
      description: 'Generate a downloadable Excel (.xlsx) attendance report for a date range or month.',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'this month, last month, last 30 days, etc.' },
          startDate: { type: 'string', description: 'YYYY-MM-DD' },
          endDate: { type: 'string', description: 'YYYY-MM-DD' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
          department: { type: 'string', description: 'Optional department name' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange(args as any);
        const [companyName, rows] = await Promise.all([
          getCompanyName(companyId),
          fetchScopedAttendanceRows(ctx, companyId, range.startDate, range.endDate, args.department ? String(args.department) : undefined),
        ]);
        const mapped = rows.map((r) => ({
          empId: `EMP-${String(r.userId).slice(0, 6).toUpperCase()}`,
          employeeName: String(r.employeeName || '').trim(),
          department: String(r.departmentName || 'General'),
          date: String(r.workDate),
          checkIn: fmtTime(r.checkInAt),
          checkOut: fmtTime(r.checkOutAt),
          workingHours: +(Number(r.totalMinutes || 0) / 60).toFixed(2),
          overtimeHours: +(Number(r.overtimeMinutes || 0) / 60).toFixed(2),
          lateStatus: Number(r.lateMinutes || 0) > 0 ? `${r.lateMinutes}m Late` : 'On Time',
          status: String(r.status || 'Present'),
        }));
        const totalHrs = +mapped.reduce((s, r) => s + r.workingHours, 0).toFixed(2);
        const totalOt = +mapped.reduce((s, r) => s + r.overtimeHours, 0).toFixed(2);
        const buf = await reports.buildExcelBuffer({
          sheetName: 'Attendance',
          title: `${companyName} — Attendance Report`,
          subtitle: `Period: ${range.startDate} to ${range.endDate}`,
          columns: [
            { header: 'Employee ID', key: 'empId', width: 14 },
            { header: 'Employee Name', key: 'employeeName', width: 24 },
            { header: 'Department', key: 'department', width: 18 },
            { header: 'Date', key: 'date', width: 14 },
            { header: 'Check-In', key: 'checkIn', width: 12 },
            { header: 'Check-Out', key: 'checkOut', width: 12 },
            { header: 'Working Hours', key: 'workingHours', width: 15, numFmt: '0.00' },
            { header: 'Overtime (Hrs)', key: 'overtimeHours', width: 15, numFmt: '0.00' },
            { header: 'Late Status', key: 'lateStatus', width: 14 },
            { header: 'Status', key: 'status', width: 14 },
          ],
          rows: mapped,
          totalsRow: {
            empId: 'TOTAL',
            employeeName: `${mapped.length} Records`,
            workingHours: totalHrs,
            overtimeHours: totalOt,
          },
        });
        const attachment = await reports.saveReportBuffer(ctx, {
          reportType: 'attendance_excel',
          fileName: `Attendance_${range.startDate}_to_${range.endDate}.xlsx`,
          fileType: 'xlsx',
          buffer: buf,
        });
        return { recordCount: mapped.length, totalWorkedHours: totalHrs, totalOvertimeHours: totalOt, attachment };
      },
    },
    {
      name: 'generate_attendance_pdf',
      description: 'Generate a downloadable PDF attendance report for a date range or month.',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string', description: 'this month, last month, etc.' },
          startDate: { type: 'string', description: 'YYYY-MM-DD' },
          endDate: { type: 'string', description: 'YYYY-MM-DD' },
          department: { type: 'string', description: 'Optional department name' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const range = resolveDateRange(args as any);
        const [companyName, rows] = await Promise.all([
          getCompanyName(companyId),
          fetchScopedAttendanceRows(ctx, companyId, range.startDate, range.endDate, args.department ? String(args.department) : undefined),
        ]);
        const tableRows = rows.map((r) => [
          `EMP-${String(r.userId).slice(0, 6).toUpperCase()}`,
          String(r.employeeName || '').trim(),
          String(r.departmentName || 'General'),
          String(r.workDate),
          fmtTime(r.checkInAt),
          fmtTime(r.checkOutAt),
          `${(Number(r.totalMinutes || 0) / 60).toFixed(2)}h`,
          `${(Number(r.overtimeMinutes || 0) / 60).toFixed(2)}h`,
          String(r.status || 'Present'),
        ]);
        const totalHrs = +(rows.reduce((s, r) => s + Number(r.totalMinutes || 0), 0) / 60).toFixed(2);
        const buf = await reports.buildTablePdfBuffer({
          companyName,
          title: 'Attendance Report',
          subtitle: `Period: ${range.startDate} to ${range.endDate}`,
          headers: ['Emp ID', 'Employee', 'Dept', 'Date', 'In', 'Out', 'Hours', 'OT', 'Status'],
          colWidths: [72, 130, 88, 76, 62, 62, 58, 52, 85],
          rows: tableRows,
          footerNote: `Total Records: ${rows.length} | Total Worked Hours: ${totalHrs} hrs`,
        });
        const attachment = await reports.saveReportBuffer(ctx, {
          reportType: 'attendance_pdf',
          fileName: `Attendance_${range.startDate}_to_${range.endDate}.pdf`,
          fileType: 'pdf',
          buffer: buf,
        });
        return { recordCount: rows.length, totalWorkedHours: totalHrs, attachment };
      },
    },
    {
      name: 'generate_payroll_excel',
      description: 'Generate downloadable Excel (.xlsx) company payroll report for a month (HR/Admin only).',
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
        const [companyName, list] = await Promise.all([
          getCompanyName(companyId),
          payroll.listPayrolls(companyId, { year: range.year, month: range.month }),
        ]);
        const rows = list.map((r) => ({
          empId: `EMP-${r.userId.slice(0, 6).toUpperCase()}`,
          employeeName: r.userName || 'Employee',
          basicSalary: r.earnedBasicSalary,
          allowances: r.hra + r.da + r.otherAllowances + r.travelAllowance + r.medicalAllowance,
          overtimePay: r.overtimePay,
          grossSalary: r.grossSalary,
          workingDays: r.workingDays,
          paidDays: Number(r.presentDays || 0) + Number(r.paidLeaveDays || 0),
          pfDeduction: r.employeePfAmount,
          otherDeductions: r.professionalTax + r.tds + r.advanceSalaryDeduction + r.loanDeduction + r.otherDeductions,
          netSalary: r.netSalary,
          status: r.status,
        }));
        const buf = await reports.buildExcelBuffer({
          sheetName: 'Payroll',
          title: `${companyName} — Payroll Report`,
          subtitle: `Month: ${range.year}-${String(range.month).padStart(2, '0')}`,
          columns: [
            { header: 'Employee ID', key: 'empId', width: 14 },
            { header: 'Employee Name', key: 'employeeName', width: 24 },
            { header: 'Basic Salary', key: 'basicSalary', width: 15, numFmt: '#,##0.00' },
            { header: 'Allowances', key: 'allowances', width: 15, numFmt: '#,##0.00' },
            { header: 'Overtime Pay', key: 'overtimePay', width: 15, numFmt: '#,##0.00' },
            { header: 'Gross Salary', key: 'grossSalary', width: 15, numFmt: '#,##0.00' },
            { header: 'Working Days', key: 'workingDays', width: 14 },
            { header: 'Paid Days', key: 'paidDays', width: 12 },
            { header: 'PF Deduction', key: 'pfDeduction', width: 14, numFmt: '#,##0.00' },
            { header: 'Other Deductions', key: 'otherDeductions', width: 16, numFmt: '#,##0.00' },
            { header: 'Net Salary', key: 'netSalary', width: 15, numFmt: '#,##0.00' },
            { header: 'Status', key: 'status', width: 12 },
          ],
          rows,
          totalsRow: {
            empId: 'TOTAL',
            employeeName: `${rows.length} Staff`,
            grossSalary: +rows.reduce((s, r) => s + r.grossSalary, 0).toFixed(2),
            pfDeduction: +rows.reduce((s, r) => s + r.pfDeduction, 0).toFixed(2),
            netSalary: +rows.reduce((s, r) => s + r.netSalary, 0).toFixed(2),
          },
        });
        const attachment = await reports.saveReportBuffer(ctx, {
          reportType: 'payroll_excel',
          fileName: `Payroll_${range.year}-${String(range.month).padStart(2, '0')}.xlsx`,
          fileType: 'xlsx',
          buffer: buf,
        });
        return { recordCount: rows.length, attachment };
      },
    },
    {
      name: 'generate_payroll_pdf',
      description: 'Generate downloadable PDF company payroll report for a month (HR/Admin only).',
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
        const [companyName, list] = await Promise.all([
          getCompanyName(companyId),
          payroll.listPayrolls(companyId, { year: range.year, month: range.month }),
        ]);
        const tableRows = list.map((r) => [
          `EMP-${r.userId.slice(0, 6).toUpperCase()}`,
          r.userName || 'Employee',
          String(r.presentDays),
          `${r.overtimeHours}h`,
          r.grossSalary.toFixed(2),
          r.employeePfAmount.toFixed(2),
          r.totalDeductions.toFixed(2),
          r.netSalary.toFixed(2),
          r.status,
        ]);
        const totalNet = list.reduce((s, r) => s + r.netSalary, 0).toFixed(2);
        const buf = await reports.buildTablePdfBuffer({
          companyName,
          title: 'Monthly Payroll Report',
          subtitle: `Month: ${range.year}-${String(range.month).padStart(2, '0')}`,
          headers: ['Emp ID', 'Employee', 'Days', 'OT', 'Gross', 'PF', 'Deduct', 'Net Pay', 'Status'],
          colWidths: [72, 130, 46, 48, 82, 72, 74, 86, 75],
          rows: tableRows,
          footerNote: `Total Employees: ${list.length} | Total Net Payroll: INR ${totalNet}`,
        });
        const attachment = await reports.saveReportBuffer(ctx, {
          reportType: 'payroll_pdf',
          fileName: `Payroll_${range.year}-${String(range.month).padStart(2, '0')}.pdf`,
          fileType: 'pdf',
          buffer: buf,
        });
        return { recordCount: list.length, attachment };
      },
    },
    {
      name: 'generate_salary_slip_pdf',
      description: 'Generate official downloadable PDF Salary Slip for own salary (or specific employee for HR/Admin).',
      parameters: {
        type: 'object',
        properties: {
          employeeId: { type: 'string', description: 'Optional userId (HR/Admin only)' },
          period: { type: 'string', description: 'last month, this month' },
          month: { type: 'number', description: '1-12' },
          year: { type: 'number', description: 'e.g. 2026' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId) && ctx.roleUpper !== 'SUPER_ADMIN',
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const targetId = args.employeeId ? String(args.employeeId) : ctx.actor.id;
        assertCanViewSalary(ctx, targetId);
        const range = resolveDateRange({ ...args, period: (args.period as string) || 'last month' } as any);
        const records = await payroll.listPayrolls(companyId, { userId: targetId, year: range.year, month: range.month });
        const rec = records[0];
        if (!rec) {
          return { message: `No salary slip generated for ${range.year}-${String(range.month).padStart(2, '0')}.` };
        }
        const bankInfo = await payroll.bankStatus(companyId, rec.userId).catch(() => null);
        const bankMeta = bankInfo?.bank
          ? {
              bankName: String(bankInfo.bank.bankName || ''),
              accountNumber: String(bankInfo.bank.accountNumber || ''),
              ifsc: String(bankInfo.bank.ifsc || ''),
            }
          : null;
        const buf = await payrollPdf.generatePayslipPdf(rec, bankMeta);
        const attachment = await reports.saveReportBuffer(ctx, {
          reportType: 'salary_slip_pdf',
          fileName: `Salary_Slip_${rec.payrollMonth}_${rec.userId.slice(0, 6)}.pdf`,
          fileType: 'pdf',
          buffer: buf,
        });
        return {
          payrollMonth: rec.payrollMonth,
          netSalary: rec.netSalary,
          grossSalary: rec.grossSalary,
          employeePfAmount: rec.employeePfAmount,
          attachment,
        };
      },
    },
    {
      name: 'generate_leave_excel',
      description: 'Generate downloadable Excel (.xlsx) leave balance and leave history report.',
      parameters: {
        type: 'object',
        properties: { year: { type: 'number', description: 'e.g. 2026' } },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const year = Number(args.year) || new Date().getFullYear();
        const companyName = await getCompanyName(companyId);
        const canCompany = canManageLeaves(ctx) || isManagerRole(ctx.roleUpper);

        let userRows: RowDataPacket[] = [];
        if (canCompany) {
          const [u] = await db.query<RowDataPacket[]>(
            "SELECT id, CONCAT(IFNULL(firstName,''), ' ', IFNULL(lastName,'')) AS name FROM users WHERE companyId = ? AND status = 'Active' AND deletedAt IS NULL ORDER BY name ASC LIMIT 200",
            [companyId],
          );
          userRows =
            isManagerRole(ctx.roleUpper) && !isAdminOrHrRole(ctx.roleUpper)
              ? u.filter((r) => ctx.managedTeamUserIds.includes(String(r.id)))
              : u;
        } else {
          userRows = [{ id: ctx.actor.id, name: `${ctx.actor.firstName || ''} ${ctx.actor.lastName || ''}`.trim() } as RowDataPacket];
        }

        const excelRows: Array<Record<string, unknown>> = [];
        for (const u of userRows) {
          const types = await leaves.listTypes(companyId, String(u.id), year);
          for (const t of types.data || []) {
            excelRows.push({
              employeeName: String(u.name || 'Employee'),
              leaveType: t.name,
              totalLeave: t.daysPerYear ?? 'Unlimited',
              usedLeave: t.usedDays,
              remainingLeave: t.remainingDays ?? 'Unlimited',
              status: 'Active',
            });
          }
        }

        const buf = await reports.buildExcelBuffer({
          sheetName: 'Leave Balance',
          title: `${companyName} — Leave Balance Report`,
          subtitle: `Year: ${year}`,
          columns: [
            { header: 'Employee Name', key: 'employeeName', width: 24 },
            { header: 'Leave Type', key: 'leaveType', width: 20 },
            { header: 'Total Leave', key: 'totalLeave', width: 14 },
            { header: 'Used Leave', key: 'usedLeave', width: 14 },
            { header: 'Remaining Leave', key: 'remainingLeave', width: 16 },
            { header: 'Status', key: 'status', width: 12 },
          ],
          rows: excelRows,
        });
        const attachment = await reports.saveReportBuffer(ctx, {
          reportType: 'leave_excel',
          fileName: `Leave_Balance_${year}.xlsx`,
          fileType: 'xlsx',
          buffer: buf,
        });
        return { recordCount: excelRows.length, attachment };
      },
    },
    {
      name: 'generate_leave_pdf',
      description: 'Generate downloadable PDF leave balance report.',
      parameters: {
        type: 'object',
        properties: { year: { type: 'number', description: 'e.g. 2026' } },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const year = Number(args.year) || new Date().getFullYear();
        const companyName = await getCompanyName(companyId);
        const types = await leaves.listTypes(companyId, ctx.actor.id, year);
        const empName = `${ctx.actor.firstName || ''} ${ctx.actor.lastName || ''}`.trim() || ctx.actor.email;
        const rows = (types.data || []).map((t) => [
          empName,
          t.name,
          String(t.daysPerYear ?? 'Unlimited'),
          String(t.usedDays),
          String(t.remainingDays ?? 'Unlimited'),
          'Active',
        ]);
        const buf = await reports.buildTablePdfBuffer({
          companyName,
          title: 'Leave Balance Report',
          subtitle: `Year: ${year}`,
          headers: ['Employee Name', 'Leave Type', 'Total Leave', 'Used Leave', 'Remaining', 'Status'],
          colWidths: [170, 140, 95, 95, 95, 85],
          rows,
        });
        const attachment = await reports.saveReportBuffer(ctx, {
          reportType: 'leave_pdf',
          fileName: `Leave_Balance_${year}.pdf`,
          fileType: 'pdf',
          buffer: buf,
        });
        return { recordCount: rows.length, attachment };
      },
    },
    {
      name: 'generate_employee_excel',
      description: 'Generate downloadable Excel (.xlsx) directory of company employees (HR/Admin only).',
      parameters: { type: 'object', properties: {} },
      isPermitted: (ctx) => isAdminOrHrRole(ctx.roleUpper) || canManageUsers(ctx),
      execute: async (ctx) => {
        const companyId = requireCompanyId(ctx);
        const [companyName, [rows]] = await Promise.all([
          getCompanyName(companyId),
          db.query<RowDataPacket[]>(
            `SELECT u.id, CONCAT(IFNULL(u.firstName,''), ' ', IFNULL(u.lastName,'')) AS employeeName,
                    u.email, u.role, u.status, u.phone, DATE_FORMAT(u.joinedOn, '%Y-%m-%d') AS joinedOn,
                    IFNULL(d.name, 'General') AS departmentName
             FROM users u
             LEFT JOIN departments d ON d.id = u.departmentId
             WHERE u.companyId = ? AND u.deletedAt IS NULL
             ORDER BY employeeName ASC`,
            [companyId],
          ),
        ]);
        const mapped = rows.map((r) => ({
          empId: `EMP-${String(r.id).slice(0, 6).toUpperCase()}`,
          employeeName: String(r.employeeName || '').trim(),
          email: String(r.email || ''),
          role: String(r.role || ''),
          department: String(r.departmentName || 'General'),
          phone: String(r.phone || '—'),
          joinedOn: String(r.joinedOn || '—'),
          status: String(r.status || 'Active'),
        }));
        const buf = await reports.buildExcelBuffer({
          sheetName: 'Employees',
          title: `${companyName} — Employee Directory`,
          subtitle: `Total Employees: ${mapped.length}`,
          columns: [
            { header: 'Employee ID', key: 'empId', width: 14 },
            { header: 'Name', key: 'employeeName', width: 24 },
            { header: 'Email', key: 'email', width: 28 },
            { header: 'Role', key: 'role', width: 14 },
            { header: 'Department', key: 'department', width: 18 },
            { header: 'Phone', key: 'phone', width: 16 },
            { header: 'Joined On', key: 'joinedOn', width: 14 },
            { header: 'Status', key: 'status', width: 12 },
          ],
          rows: mapped,
        });
        const attachment = await reports.saveReportBuffer(ctx, {
          reportType: 'employee_excel',
          fileName: `Employees_${new Date().toISOString().slice(0, 10)}.xlsx`,
          fileType: 'xlsx',
          buffer: buf,
        });
        return { recordCount: mapped.length, attachment };
      },
    },
  ];
}
