import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { RowDataPacket } from 'mysql2';
import { ATTENDANCE_STATUSES, type AttendanceStatus } from '../../attendance/attendance.model.js';
import { AttendanceService } from '../../attendance/attendance.service.js';
import { TeamChatGateway } from '../../chat/chat.gateway.js';
import type { ChatService } from '../../chat/chat.service.js';
import { db } from '../../config/database.js';
import { eachLeaveDate, LEAVE_PORTIONS, type LeavePortion } from '../../leave/leave.model.js';
import { LeaveService } from '../../leave/leave.service.js';
import { hasPermission } from '../../permission/permission.model.js';
import { RecruitmentService } from '../../recruitment/recruitment.service.js';
import { ResignationService } from '../../resignation/resignation.service.js';
import { MailService } from '../../service/mail.service.js';
import { UserService } from '../../user/user.service.js';
import type { AiToolDefinition } from '../ai.model.js';
import { isAdminOrHrRole, requireCompanyId } from '../ai.permissions.js';

function assertIsoDate(value: unknown, field: string): string {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new BadRequestException(`${field} must be in YYYY-MM-DD format.`);
  }
  return text;
}

async function resolveCompanyEmployee(
  companyId: string,
  employeeId?: unknown,
  employeeName?: unknown,
): Promise<{ id: string; email: string; fullName: string; role: string }> {
  const id = String(employeeId || '').trim();
  const q = String(employeeName || '').trim();
  if (!id && !q) {
    throw new BadRequestException('Please provide employeeName or employeeId.');
  }
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, email, role, CONCAT(IFNULL(firstName,''), ' ', IFNULL(lastName,'')) AS fullName
     FROM users
     WHERE companyId = ? AND deletedAt IS NULL
       AND (id = ? OR email = ? OR CONCAT(IFNULL(firstName,''), ' ', IFNULL(lastName,'')) LIKE ?)
     LIMIT 3`,
    [companyId, id || q, q.toLowerCase(), `%${q}%`],
  );
  if (!rows.length) {
    throw new BadRequestException(`No active employee matching "${q || id}" was found in your company.`);
  }
  const row = rows[0];
  return {
    id: String(row.id),
    email: String(row.email),
    fullName: String(row.fullName || row.email).trim(),
    role: String(row.role || ''),
  };
}

function getBackendPublicOrigin(): string {
  const explicit = (process.env.BACKEND_PUBLIC_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  const railway = (process.env.RAILWAY_PUBLIC_DOMAIN || '').trim();
  if (railway) return `https://${railway}`;
  return `http://localhost:${Number(process.env.PORT) || 4000}`;
}

export function buildRoleActionTools(deps: {
  users: UserService;
  mail: MailService;
  leaves: LeaveService;
  attendance: AttendanceService;
  resignations: ResignationService;
  recruitment: RecruitmentService;
  gateway: TeamChatGateway;
  teamChat: ChatService;
}): AiToolDefinition[] {
  const { users, mail, leaves, attendance, resignations, recruitment, gateway, teamChat } = deps;

  return [
    {
      name: 'send_password_reset_link',
      description:
        'Send a Forgot Password / Reset Password link to the user own email, or (for Admin/HR/Manager with users.manage permission) to a company employee email.',
      parameters: {
        type: 'object',
        properties: {
          email: { type: 'string', description: 'Target email address (optional; defaults to own email)' },
          employeeName: { type: 'string', description: 'Optional employee name (Admin/HR/Manager only)' },
        },
      },
      isPermitted: () => true,
      execute: async (ctx, args) => {
        const requestedEmail = String(args.email || '').trim().toLowerCase();
        const requestedName = String(args.employeeName || '').trim();
        let targetEmail = ctx.actor.email;

        if (requestedName || (requestedEmail && requestedEmail !== ctx.actor.email.toLowerCase())) {
          if (!hasPermission(ctx.actor.role, 'users.manage')) {
            throw new ForbiddenException('You can only request a password reset link for your own account.');
          }
          const companyId = requireCompanyId(ctx);
          const emp = await resolveCompanyEmployee(companyId, undefined, requestedName || requestedEmail);
          targetEmail = emp.email;
        }

        const reset = await users.createPasswordReset(targetEmail);
        const link = `${getBackendPublicOrigin()}/api/users/reset-password?token=${reset.token}`;
        try {
          await mail.sendResetLink(reset.user.email, reset.user.firstName, link);
        } catch (err) {
          await users.deletePasswordReset(reset.id);
          throw err;
        }
        return {
          sent: true,
          email: reset.user.email,
          message: `A password reset link has been sent to ${reset.user.email}.`,
        };
      },
    },
    {
      name: 'create_leave_type',
      description: 'Create a new leave type for the company (Admin/HR with leave.type.manage permission).',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Leave type name (e.g., Bereavement Leave, Paternity Leave)' },
          daysPerYear: { type: 'number', description: 'Annual days allowed (omit or null for unlimited)' },
        },
        required: ['name'],
      },
      isPermitted: (ctx) => Boolean(ctx.companyId) && hasPermission(ctx.actor.role, 'leave.type.manage'),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const name = String(args.name || '').trim();
        if (!name) throw new BadRequestException('name is required.');
        const days = args.daysPerYear == null ? null : Number(args.daysPerYear);
        const created = await leaves.createType(companyId, name, days);
        return { created: true, leaveType: created };
      },
    },
    {
      name: 'apply_leave_for_employee',
      description: 'Apply leave on behalf of an employee in the company (Admin/HR with leave.apply.other or leave.manage).',
      parameters: {
        type: 'object',
        properties: {
          employeeName: { type: 'string', description: 'Employee name or email' },
          employeeId: { type: 'string', description: 'Optional employee userId' },
          leaveType: { type: 'string', description: 'Leave type name' },
          startDate: { type: 'string', description: 'YYYY-MM-DD' },
          endDate: { type: 'string', description: 'YYYY-MM-DD (optional; defaults to startDate)' },
          portion: { type: 'string', description: 'Full Day, First Half, or Second Half' },
          reason: { type: 'string', description: 'Reason for leave' },
        },
        required: ['leaveType', 'startDate', 'reason'],
      },
      isPermitted: (ctx) =>
        Boolean(ctx.companyId) &&
        (hasPermission(ctx.actor.role, 'leave.apply.other') || hasPermission(ctx.actor.role, 'leave.manage')),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const emp = await resolveCompanyEmployee(companyId, args.employeeId, args.employeeName);
        if (['ADMIN', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN'].includes(emp.role.toUpperCase())) {
          throw new BadRequestException('Admins do not have employee leave accounts.');
        }
        const startDate = assertIsoDate(args.startDate, 'startDate');
        const endDate = args.endDate ? assertIsoDate(args.endDate, 'endDate') : startDate;
        const leaveType = await leaves.requireType(companyId, args.leaveType);
        const dates = eachLeaveDate(startDate, endDate);
        if (!dates.length || dates.length > 31) {
          throw new BadRequestException('A leave request can cover 1 to 31 days.');
        }
        const rawPortion = String(args.portion || 'Full Day').trim().toLowerCase().replace(/[_-]+/g, ' ');
        const portion = (LEAVE_PORTIONS.find((p) => p.toLowerCase() === rawPortion) || 'Full Day') as LeavePortion;
        const reason = String(args.reason || '').trim().slice(0, 500);
        if (!reason) throw new BadRequestException('reason is required.');

        const leave = await leaves.create({
          companyId,
          userId: emp.id,
          appliedBy: ctx.actor.id,
          leaveType,
          days: dates.map((date) => ({ date, portion: dates.length === 1 ? portion : ('Full Day' as const) })),
          reason,
        });
        gateway.pushNotice({
          companyId,
          rooms: [`notice-leave:${companyId}`],
          userIds: [emp.id],
          kind: 'leave',
          title: 'Leave applied',
          message: `${leave.userName || emp.fullName} leave applied for ${leave.leaveType} (${leave.startDate} to ${leave.endDate}).`,
          module: 'leaves',
        });
        return { submitted: true, leaveId: leave.id, employeeName: emp.fullName, status: leave.status };
      },
    },
    {
      name: 'correct_employee_attendance',
      description: 'Directly correct or update an employee attendance record for a date (HR/Admin/Supervisor with attendance.manage).',
      parameters: {
        type: 'object',
        properties: {
          employeeName: { type: 'string', description: 'Employee name or email' },
          employeeId: { type: 'string', description: 'Optional employee userId' },
          date: { type: 'string', description: 'Attendance date in YYYY-MM-DD' },
          status: { type: 'string', description: 'Present, Absent, Half Day, Leave, or Work From Home' },
          reason: { type: 'string', description: 'Correction reason (min 3 chars)' },
          note: { type: 'string', description: 'Optional note' },
        },
        required: ['date', 'reason'],
      },
      isPermitted: (ctx) =>
        Boolean(ctx.companyId) && (hasPermission(ctx.actor.role, 'attendance.manage') || isAdminOrHrRole(ctx.roleUpper)),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const emp = await resolveCompanyEmployee(companyId, args.employeeId, args.employeeName);
        const date = assertIsoDate(args.date, 'date');
        const reason = String(args.reason || '').trim().slice(0, 255);
        if (reason.length < 3) throw new BadRequestException('reason must be at least 3 characters.');

        const [rows] = await db.query<RowDataPacket[]>(
          'SELECT id FROM attendance WHERE companyId = ? AND userId = ? AND workDate = ? LIMIT 1',
          [companyId, emp.id, date],
        );
        if (!rows.length) {
          throw new BadRequestException(`No attendance record found for ${emp.fullName} on ${date}.`);
        }

        let status: AttendanceStatus | undefined;
        if (args.status) {
          const matched = ATTENDANCE_STATUSES.find((s) => s.toLowerCase() === String(args.status).trim().toLowerCase());
          if (!matched) throw new BadRequestException(`Invalid status. Use: ${ATTENDANCE_STATUSES.join(', ')}`);
          status = matched;
        }

        await attendance.correct(String(rows[0].id), ctx.actor.id, {
          reason,
          status,
          note: args.note ? String(args.note).trim() : undefined,
        });
        return { corrected: true, employeeName: emp.fullName, date, status: status || 'Updated', reason };
      },
    },
    {
      name: 'list_resignations',
      description: 'List resignation requests (Admin/HR see all company resignations; employees see their own).',
      parameters: { type: 'object', properties: {} },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx) => {
        const companyId = requireCompanyId(ctx);
        const list = await resignations.list(companyId, ctx.actor.id, isAdminOrHrRole(ctx.roleUpper));
        return { count: list.length, resignations: list.slice(0, 25) };
      },
    },
    {
      name: 'list_job_openings',
      description: 'List company job openings / recruitment requisitions (Admin/HR with recruitment.manage permission).',
      parameters: { type: 'object', properties: {} },
      isPermitted: (ctx) => Boolean(ctx.companyId) && hasPermission(ctx.actor.role, 'recruitment.manage'),
      execute: async (ctx) => {
        const companyId = requireCompanyId(ctx);
        return recruitment.listOpenings(companyId, 1, 20);
      },
    },
    {
      name: 'list_job_applications',
      description: 'List candidate job applications in recruitment pipeline (Admin/HR with recruitment.manage permission).',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', description: 'Optional stage filter (Applied, Screening, Interview, Offer Sent, Hired)' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId) && hasPermission(ctx.actor.role, 'recruitment.manage'),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        return recruitment.listApplications(companyId, 1, 20, {
          status: args.status ? (String(args.status).trim() as any) : undefined,
        });
      },
    },
    {
      name: 'send_team_chat_message',
      description:
        'Send a direct message in Team Chat to HR, Admin, Manager, or any employee in the company.',
      parameters: {
        type: 'object',
        properties: {
          recipientName: { type: 'string', description: 'Recipient name or email (optional if recipientRole is provided)' },
          recipientRole: { type: 'string', description: 'Optional role such as HR, ADMIN, MANAGER, SUPERVISOR' },
          message: { type: 'string', description: 'Message text to send in Team Chat' },
        },
        required: ['message'],
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const text = String(args.message || '').trim();
        if (!text) throw new BadRequestException('message is required.');
        const targetRole = String(args.recipientRole || '').trim().toUpperCase();
        const targetName = String(args.recipientName || '').trim();

        let recipient: { id: string; fullName: string; role: string } | null = null;
        if (targetRole || ['HR', 'ADMIN', 'MANAGER', 'SUPERVISOR'].includes(targetName.toUpperCase())) {
          const roleToFind = targetRole || targetName.toUpperCase();
          const [roleRows] = await db.query<RowDataPacket[]>(
            `SELECT id, role, CONCAT(IFNULL(firstName,''), ' ', IFNULL(lastName,'')) AS fullName
             FROM users
             WHERE companyId = ? AND deletedAt IS NULL AND status = 'Active' AND UPPER(role) = ? AND id <> ?
             ORDER BY createdAt ASC LIMIT 1`,
            [companyId, roleToFind, ctx.actor.id],
          );
          if (roleRows.length) {
            recipient = {
              id: String(roleRows[0].id),
              fullName: String(roleRows[0].fullName || roleToFind).trim(),
              role: String(roleRows[0].role),
            };
          }
        }
        if (!recipient && targetName) {
          const emp = await resolveCompanyEmployee(companyId, undefined, targetName);
          recipient = { id: emp.id, fullName: emp.fullName, role: emp.role };
        }
        if (!recipient) {
          throw new BadRequestException('Please specify which person or role (e.g., HR or employee name) to message.');
        }

        const sent = await teamChat.sendDirect(ctx.actor, recipient.id, text);
        gateway.pushDirect(sent);
        return {
          sent: true,
          recipientName: recipient.fullName,
          recipientRole: recipient.role,
          message: sent.text,
          sentAt: sent.createdAt,
        };
      },
    },
  ];
}
