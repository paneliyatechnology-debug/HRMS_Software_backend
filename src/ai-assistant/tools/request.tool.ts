import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2';
import { indiaToday } from '../../attendance/attendance.logic.js';
import { db } from '../../config/database.js';
import { eachLeaveDate, LEAVE_PORTIONS, type LeavePortion } from '../../leave/leave.model.js';
import { LeaveService } from '../../leave/leave.service.js';
import { TeamChatGateway } from '../../chat/chat.gateway.js';
import { NoticeService } from '../../notice/notice.service.js';
import { ResignationService } from '../../resignation/resignation.service.js';
import type { AiToolDefinition } from '../ai.model.js';
import { canManageLeaves, isAdminOrHrRole, isManagerRole, requireCompanyId } from '../ai.permissions.js';

function assertIsoDate(value: unknown, field: string): string {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new BadRequestException(`${field} must be in YYYY-MM-DD format.`);
  }
  const [y, m, d] = text.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new BadRequestException(`${field} is not a valid calendar date.`);
  }
  return text;
}

function normalizePortion(value: unknown): LeavePortion {
  if (!value) return 'Full Day';
  const text = String(value).trim().toLowerCase().replace(/[_-]+/g, ' ');
  const found = LEAVE_PORTIONS.find((p) => p.toLowerCase() === text);
  if (!found) {
    throw new BadRequestException('portion must be Full Day, First Half, or Second Half.');
  }
  return found;
}

async function findCompanyOfficeUserIds(companyId: string, excludeUserId?: string): Promise<string[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id FROM users
     WHERE companyId = ? AND deletedAt IS NULL AND status = 'Active'
       AND UPPER(role) IN ('ADMIN', 'HR', 'COMPANY_ADMIN', 'ORG_ADMIN')`,
    [companyId],
  );
  return rows.map((r) => String(r.id)).filter((id) => id && id !== excludeUserId);
}

export function buildRequestTools(
  leaves: LeaveService,
  resignations: ResignationService,
  notices: NoticeService,
  gateway: TeamChatGateway,
): AiToolDefinition[] {
  return [
    {
      name: 'list_available_leave_types',
      description: 'List available leave types and remaining balance for the current user before applying for leave.',
      parameters: {
        type: 'object',
        properties: {
          year: { type: 'number', description: 'Optional year, defaults to current year' },
        },
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const year = Number(args.year) || Number(indiaToday().slice(0, 4));
        const types = await leaves.listTypes(companyId, ctx.actor.id, year);
        return { year, leaveTypes: types };
      },
    },
    {
      name: 'apply_leave_request',
      description:
        'Submit a leave request for the authenticated employee. Ask the user for missing fields (leaveType, startDate, endDate/portion, reason) before calling.',
      parameters: {
        type: 'object',
        properties: {
          leaveType: { type: 'string', description: 'Exact leave type name (e.g., Casual Leave, Sick Leave, Earned Leave)' },
          startDate: { type: 'string', description: 'Start date in YYYY-MM-DD format' },
          endDate: { type: 'string', description: 'End date in YYYY-MM-DD format (optional; defaults to startDate)' },
          portion: { type: 'string', description: 'Full Day, First Half, or Second Half (optional; defaults to Full Day)' },
          reason: { type: 'string', description: 'Reason for leave' },
        },
        required: ['leaveType', 'startDate', 'reason'],
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        if (['ADMIN', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN'].includes(ctx.roleUpper)) {
          throw new BadRequestException('Company Admins do not have employee leave accounts.');
        }
        const startDate = assertIsoDate(args.startDate, 'startDate');
        const endDate = args.endDate ? assertIsoDate(args.endDate, 'endDate') : startDate;
        if (endDate < startDate) {
          throw new BadRequestException('endDate must be on or after startDate.');
        }
        const portion = normalizePortion(args.portion);
        const reason = String(args.reason || '').trim().slice(0, 500);
        if (!reason) throw new BadRequestException('reason is required.');

        const leaveType = await leaves.requireType(companyId, args.leaveType);
        const dates = eachLeaveDate(startDate, endDate);
        if (!dates.length || dates.length > 31) {
          throw new BadRequestException('A leave request can cover between 1 and 31 days.');
        }
        const days = dates.map((date) => ({
          date,
          portion: dates.length === 1 ? portion : ('Full Day' as const),
        }));

        const leave = await leaves.create({
          companyId,
          userId: ctx.actor.id,
          appliedBy: ctx.actor.id,
          leaveType,
          days,
          reason,
        });

        gateway.pushNotice({
          companyId,
          rooms: [`notice-leave:${companyId}`],
          kind: 'leave',
          title: 'Leave applied',
          message: `${leave.userName || 'An employee'} applied for ${leave.leaveType || 'leave'} (${leave.startDate} to ${leave.endDate}).`,
          module: 'leaves',
        });

        return {
          submitted: true,
          leaveId: leave.id,
          leaveType: leave.leaveType,
          startDate: leave.startDate,
          endDate: leave.endDate,
          totalDays: leave.totalDays,
          status: leave.status,
          reason: leave.reason,
        };
      },
    },
    {
      name: 'cancel_my_leave_request',
      description: 'Cancel one of the authenticated user own leave requests by leaveId and reason.',
      parameters: {
        type: 'object',
        properties: {
          leaveId: { type: 'string', description: 'The leave request ID to cancel' },
          reason: { type: 'string', description: 'Reason for cancelling the leave' },
        },
        required: ['leaveId', 'reason'],
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const leaveId = String(args.leaveId || '').trim();
        const reason = String(args.reason || '').trim().slice(0, 500);
        if (!leaveId || !reason) throw new BadRequestException('leaveId and reason are required.');

        const current = await leaves.findOne(leaveId);
        if (!current || current.companyId !== companyId || current.userId !== ctx.actor.id) {
          throw new BadRequestException('You can only cancel your own leave request.');
        }
        const leave = await leaves.cancel(leaveId, ctx.actor.id, reason);
        gateway.pushNotice({
          companyId,
          rooms: [`notice-leave:${companyId}`],
          kind: 'leave',
          title: 'Leave cancelled',
          message: `${leave.userName || 'An employee'} cancelled ${leave.leaveType || 'leave'} (${leave.startDate} to ${leave.endDate}). ${reason}`,
          module: 'leaves',
        });
        return { cancelled: true, leaveId: leave.id, status: leave.status };
      },
    },
    {
      name: 'decide_leave_request',
      description:
        'Approve or reject a pending employee leave request (Admin, HR, or Manager only). Provide either leaveId or employeeName.',
      parameters: {
        type: 'object',
        properties: {
          leaveId: { type: 'string', description: 'Pending leave request ID (optional if employeeName is provided)' },
          employeeName: { type: 'string', description: 'Employee name to find their latest pending leave request' },
          status: { type: 'string', description: 'Approved or Rejected' },
          response: { type: 'string', description: 'Approval or rejection comment (defaults to status if omitted)' },
        },
        required: ['status'],
      },
      isPermitted: (ctx) => canManageLeaves(ctx) || isManagerRole(ctx.roleUpper),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        let leaveId = String(args.leaveId || '').trim();
        const employeeName = String(args.employeeName || '').trim();
        const rawStatus = String(args.status || '').trim().toLowerCase();
        const status = rawStatus === 'approved' || rawStatus === 'approve' ? 'Approved' : rawStatus === 'rejected' || rawStatus === 'reject' ? 'Rejected' : null;
        if (!status) throw new BadRequestException('status must be Approved or Rejected.');
        const response = String(args.response || `${status} via AI Assistant`).trim().slice(0, 500);

        if (!leaveId && employeeName) {
          const [pendingRows] = await db.query<RowDataPacket[]>(
            `SELECT l.id FROM leave_requests l
             INNER JOIN users u ON u.id = l.userId AND u.deletedAt IS NULL
             WHERE l.companyId = ? AND l.status = 'Pending'
               AND CONCAT(IFNULL(u.firstName,''), ' ', IFNULL(u.lastName,'')) LIKE ?
             ORDER BY l.createdAt DESC LIMIT 1`,
            [companyId, `%${employeeName}%`],
          );
          if (!pendingRows.length) {
            throw new BadRequestException(`No pending leave request found for "${employeeName}".`);
          }
          leaveId = String(pendingRows[0].id);
        }
        if (!leaveId) throw new BadRequestException('leaveId or employeeName is required.');

        const current = await leaves.findOne(leaveId);
        if (!current || current.companyId !== companyId) {
          throw new BadRequestException('Leave request not found in your company.');
        }
        if (current.userId === ctx.actor.id) {
          throw new BadRequestException('You cannot approve or reject your own leave request.');
        }
        if (current.status !== 'Pending') {
          throw new BadRequestException('Only pending leave requests can be approved or rejected.');
        }
        const leave = await leaves.decide(leaveId, status, response, ctx.actor.id);
        gateway.pushNotice({
          companyId,
          userIds: [leave.userId],
          kind: 'leave',
          title: status === 'Approved' ? 'Leave accepted' : 'Leave rejected',
          message: `Your ${leave.leaveType || 'leave'} request (${leave.startDate} to ${leave.endDate}) was ${status.toLowerCase()}.`,
          module: 'leaves',
        });
        return { updated: true, leaveId: leave.id, status: leave.status, employeeName: leave.userName };
      },
    },
    {
      name: 'request_attendance_correction',
      description:
        'Submit an attendance correction or regularization request for a specific date and notify HR/Admin/Manager. Ask the user for date, requestedStatus or punch times, and reason first.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Attendance date in YYYY-MM-DD format' },
          requestedStatus: { type: 'string', description: 'Requested status (e.g., Present, Half Day, Work From Home)' },
          requestedInTime: { type: 'string', description: 'Optional requested check-in time (e.g., 09:30)' },
          requestedOutTime: { type: 'string', description: 'Optional requested check-out time (e.g., 18:30)' },
          reason: { type: 'string', description: 'Reason for attendance correction request' },
        },
        required: ['date', 'reason'],
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const date = assertIsoDate(args.date, 'date');
        const reason = String(args.reason || '').trim().slice(0, 400);
        if (reason.length < 3) throw new BadRequestException('reason must be at least 3 characters.');
        const requestedStatus = String(args.requestedStatus || 'Present').trim().slice(0, 60);
        const inTime = args.requestedInTime ? String(args.requestedInTime).trim().slice(0, 20) : '';
        const outTime = args.requestedOutTime ? String(args.requestedOutTime).trim().slice(0, 20) : '';

        const officeIds = await findCompanyOfficeUserIds(companyId, ctx.actor.id);
        const requestId = `ATT-REQ-${randomUUID().slice(0, 8).toUpperCase()}`;
        const empName = `${ctx.actor.firstName || ''} ${ctx.actor.lastName || ''}`.trim() || ctx.actor.email;
        const timePart = inTime || outTime ? ` (${inTime || '?'} - ${outTime || '?'})` : '';

        gateway.pushNotice({
          companyId,
          userIds: officeIds,
          kind: 'message',
          title: 'Attendance Correction Request',
          message: `${empName} requested attendance correction for ${date}: ${requestedStatus}${timePart}. Reason: ${reason} [Ref: ${requestId}]`,
          module: 'attendance',
        });

        return {
          submitted: true,
          requestId,
          date,
          requestedStatus,
          requestedInTime: inTime || null,
          requestedOutTime: outTime || null,
          reason,
          notifiedApprovers: officeIds.length,
        };
      },
    },
    {
      name: 'submit_resignation_request',
      description: 'File a formal resignation request for the authenticated employee. Ask for the resignation reason first.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'Reason for resignation' },
        },
        required: ['reason'],
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const reason = String(args.reason || '').trim();
        if (!reason) throw new BadRequestException('reason is required.');
        const resignation = await resignations.create({
          companyId,
          userId: ctx.actor.id,
          reason,
        });
        const office = await resignations.officeIds(companyId, ctx.actor.id);
        if (office.length) {
          gateway.pushNotice({
            companyId,
            userIds: office,
            kind: 'message',
            title: 'Resignation filed',
            message: `${resignation.employeeName} filed a resignation via AI Assistant. Assign the notice period.`,
            module: 'resignations',
          });
        }
        return {
          submitted: true,
          resignationId: resignation.id,
          status: resignation.status,
          resignationDate: resignation.resignationDate,
          lastWorkingDay: resignation.lastWorkingDay,
          noticePeriodDays: resignation.noticePeriodDays,
        };
      },
    },
    {
      name: 'submit_hr_request',
      description:
        'Submit any other HR/Admin request (WFH Request, Shift Change, Document/NOC, Payroll/Salary Query, Profile Update, IT/Asset Support, or Other). Ask the user for requestType, subject, details, and optional effectiveDate before calling.',
      parameters: {
        type: 'object',
        properties: {
          requestType: {
            type: 'string',
            description: 'Type of request (e.g., WFH Request, Shift Change, Document / NOC, Payroll Query, Profile Update, IT / Asset, Other)',
          },
          subject: { type: 'string', description: 'Short subject/title of the request' },
          details: { type: 'string', description: 'Full details or reason of the request' },
          effectiveDate: { type: 'string', description: 'Optional effective date (YYYY-MM-DD)' },
        },
        required: ['requestType', 'subject', 'details'],
      },
      isPermitted: (ctx) => Boolean(ctx.companyId),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const requestType = String(args.requestType || '').trim().slice(0, 80);
        const subject = String(args.subject || '').trim().slice(0, 140);
        const details = String(args.details || '').trim().slice(0, 600);
        if (!requestType || !subject || !details) {
          throw new BadRequestException('requestType, subject, and details are required.');
        }
        const effectiveDate = args.effectiveDate ? assertIsoDate(args.effectiveDate, 'effectiveDate') : null;
        const officeIds = await findCompanyOfficeUserIds(companyId, ctx.actor.id);
        const requestId = `HR-REQ-${randomUUID().slice(0, 8).toUpperCase()}`;
        const empName = `${ctx.actor.firstName || ''} ${ctx.actor.lastName || ''}`.trim() || ctx.actor.email;

        gateway.pushNotice({
          companyId,
          userIds: officeIds,
          kind: 'message',
          title: `${requestType}: ${subject}`,
          message: `${empName} submitted a ${requestType}${effectiveDate ? ` (Date: ${effectiveDate})` : ''}: ${details} [Ref: ${requestId}]`,
          module: 'notices',
        });

        return {
          submitted: true,
          requestId,
          requestType,
          subject,
          effectiveDate,
          details,
          notifiedApprovers: officeIds.length,
        };
      },
    },
    {
      name: 'publish_notice',
      description:
        'Publish a company, department, or employee notice/announcement on the Notice Board (Admin, HR, or Manager only). Ask for title, content, priority (Low/Medium/High), and targetAudience (All/Department/Specific Employee) if missing.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Notice title' },
          content: { type: 'string', description: 'Notice message content' },
          priority: { type: 'string', description: 'Low, Medium, or High (defaults to Medium)' },
          targetAudience: { type: 'string', description: 'All, Department, or Specific Employee (defaults to All)' },
          departmentName: { type: 'string', description: 'Department name when targetAudience is Department' },
          targetEmployeeId: { type: 'string', description: 'Employee userId when targetAudience is Specific Employee' },
        },
        required: ['title', 'content'],
      },
      isPermitted: (ctx) => Boolean(ctx.companyId) && (isAdminOrHrRole(ctx.roleUpper) || isManagerRole(ctx.roleUpper)),
      execute: async (ctx, args) => {
        const companyId = requireCompanyId(ctx);
        const title = String(args.title || '').trim();
        const content = String(args.content || '').trim();
        if (!title || !content) {
          throw new BadRequestException('title and content are required.');
        }
        const authorName = `${ctx.actor.firstName || ''} ${ctx.actor.lastName || ''}`.trim() || ctx.actor.email;
        const created = await notices.createBoard({
          companyId,
          authorId: ctx.actor.id,
          authorName,
          authorRole: ctx.roleUpper,
          title,
          content,
          priority: String(args.priority || 'Medium'),
          audience: String(args.targetAudience || 'All'),
          targetUserId: String(args.targetEmployeeId || ''),
          departmentName: String(args.departmentName || ''),
        });
        if (created.recipientIds.length) {
          gateway.pushNotice({
            companyId,
            userIds: created.recipientIds,
            id: `board-${created.notice.id}`,
            kind: 'message',
            title: created.notice.title,
            message: created.notice.content,
            module: 'announcements',
          });
        }
        return {
          published: true,
          noticeId: created.notice.id,
          title: created.notice.title,
          priority: created.notice.priority,
          audience: created.notice.targetAudience,
          recipientsNotified: created.recipientIds.length,
        };
      },
    },
  ];
}
