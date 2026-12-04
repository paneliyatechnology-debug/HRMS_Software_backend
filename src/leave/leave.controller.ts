import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { indiaToday } from '../attendance/attendance.logic.js';
import { ACCESS_DENIED, assertAccess, hasPermission as roleHasPermission } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { UserService } from '../user/user.service.js';
import { eachLeaveDate, LEAVE_PORTIONS, LEAVE_STATUSES, type LeaveDay, type LeavePortion, type LeaveStatus } from './leave.model.js';
import { TeamChatGateway } from '../chat/chat.gateway.js';
import { LeaveService } from './leave.service.js';

@Controller('leaves')
@UseGuards(AccessTokenGuard)
export class LeaveController {
  constructor(
    private readonly leaves: LeaveService,
    private readonly users: UserService,
    private readonly gateway: TeamChatGateway,
  ) {}

  @Post()
  async apply(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = ownCompany(actor);
    const targetId = String(body.userId || actor.id).trim();
    const forOther = targetId !== actor.id;
    if (forOther) {
      assertAccess(actor, 'leave.apply.other');
    } else {
      assertAccess(actor, 'leave.apply');
    }
    const employee = await this.users.findOne(targetId);
    if (employee.companyId !== companyId) throw new NotFoundException('User not found.');
    if (['ADMIN', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN'].includes(employee.role)) {
      throw new BadRequestException('Admins do not have leave.');
    }
    const leaveType = await this.leaves.requireType(companyId, body.leaveType);
    const days = readDays(body);
    const reason = optionalText(body.reason, 500);
    const leave = await this.leaves.create({
      companyId,
      userId: targetId,
      appliedBy: actor.id,
      leaveType,
      days,
      reason,
    });
    this.gateway.pushNotice({
      companyId,
      rooms: [`notice-leave:${companyId}`],
      userIds: targetId === actor.id ? [] : [targetId],
      kind: 'leave',
      title: 'Leave applied',
      message: `${leave.userName || 'An employee'} applied for ${leave.leaveType || 'leave'} (${leave.startDate} to ${leave.endDate}).`,
      module: 'leaves',
    });
    const balance = await this.leaves.listTypes(companyId, targetId, Number(days[0].date.slice(0, 4)));
    return { message: 'Leave applied.', leave, balance };
  }

  @Get()
  async findAll(
    @Req() request: Request,
    @Query('userId') userId = '',
    @Query('status') status = '',
    @Query('year') year = '',
    @Query('page') page = '1',
    @Query('limit') limit = '10',
  ) {
    const actor = actorOf(request);
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(limit) || 10));
    if (!actor.companyId) return { data: [], page: pageNumber, limit: pageSize, total: 0, totalPages: 1 };
    if (!hasPermission(actor, 'leave.manage') && !hasPermission(actor, 'leave.apply.other') && !hasPermission(actor, 'leave.apply')) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
    const requestedUserId = userId.trim();
    const canManage = hasPermission(actor, 'leave.manage') || hasPermission(actor, 'leave.apply.other');
    if (actor.role === 'ADMIN') {
      if (requestedUserId) await this.visibleApplicant(actor, requestedUserId);
      return this.withBalance(actor, requestedUserId, year, await this.leaves.findPage({
        companyId: actor.companyId,
        userId: requestedUserId || undefined,
        roles: requestedUserId ? undefined : ['EMPLOYEE', 'HR', 'MANAGER', 'SUPERVISOR'],
        status: readStatus(status),
        page: pageNumber,
        limit: pageSize,
      }));
    }
    if (canManage) {
      if (requestedUserId && requestedUserId !== actor.id) await this.visibleApplicant(actor, requestedUserId);
      return this.withBalance(actor, requestedUserId, year, await this.leaves.findPage({
        companyId: actor.companyId,
        userId: requestedUserId || undefined,
        roles: requestedUserId ? undefined : ['EMPLOYEE', 'MANAGER', 'SUPERVISOR'],
        includeUserId: requestedUserId ? undefined : actor.id,
        status: readStatus(status),
        page: pageNumber,
        limit: pageSize,
      }));
    }
    if (requestedUserId && requestedUserId !== actor.id) throw new ForbiddenException(ACCESS_DENIED);
    return this.withBalance(actor, actor.id, year, await this.leaves.findPage({
      companyId: actor.companyId,
      userId: actor.id,
      status: readStatus(status),
      page: pageNumber,
      limit: pageSize,
    }));
  }

  @Get(':id')
  async findOne(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const leave = await this.readable(actor, id);
    const year = Number(leave.startDate.slice(0, 4)) || Number(indiaToday().slice(0, 4));
    const balance = await this.leaves.listTypes(leave.companyId, leave.userId, year);
    return { ...leave, balance };
  }

  @Post(':id/accept')
  async accept(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    return this.decide(id, 'Approved', 'Leave accepted.', body, request);
  }

  @Post(':id/reject')
  async reject(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    return this.decide(id, 'Rejected', 'Leave rejected.', body, request);
  }

  @Post(':id/cancel')
  async cancel(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertAccess(actor, 'leave.apply');
    const current = await this.readable(actor, id);
    if (current.userId !== actor.id) throw new ForbiddenException(ACCESS_DENIED);
    const reason = String((body ?? {}).reason || '').trim();
    if (!reason) throw new BadRequestException('reason is required.');
    if (reason.length > 500) throw new BadRequestException('reason must be 500 characters or less.');
    const leave = await this.leaves.cancel(id, actor.id, reason);
    this.gateway.pushNotice({
      companyId: leave.companyId,
      rooms: [`notice-leave:${leave.companyId}`],
      kind: 'leave',
      title: 'Leave cancelled',
      message: `${leave.userName || 'An employee'} cancelled ${leave.leaveType || 'leave'} (${leave.startDate} to ${leave.endDate}). ${reason}`,
      module: 'leaves',
    });
    const year = Number(leave.startDate.slice(0, 4)) || Number(indiaToday().slice(0, 4));
    const balance = await this.leaves.listTypes(leave.companyId, leave.userId, year);
    return { message: 'Leave cancelled.', leave, balance };
  }

  private async decide(
    id: string,
    status: 'Approved' | 'Rejected',
    message: string,
    body: Record<string, unknown>,
    request: Request,
  ) {
    const actor = actorOf(request);
    assertAccess(actor, 'leave.manage');
    const current = await this.readable(actor, id);
    if (current.userId === actor.id) throw new ForbiddenException(ACCESS_DENIED);
    const applicant = await this.users.findOne(current.userId);
    if (applicant.role !== 'EMPLOYEE' && actor.role !== 'ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    if (current.status !== 'Pending') throw new BadRequestException('Only a pending leave can be accepted or rejected.');
    const response = String(body.response || '').trim();
    if (!response) throw new BadRequestException('response is required.');
    if (response.length > 500) throw new BadRequestException('response must be 500 characters or less.');
    const leave = await this.leaves.decide(id, status, response, actor.id);
    this.gateway.pushNotice({
      companyId: leave.companyId,
      userIds: [leave.userId],
      kind: 'leave',
      title: status === 'Approved' ? 'Leave accepted' : 'Leave rejected',
      message: `Your ${leave.leaveType || 'leave'} request (${leave.startDate} to ${leave.endDate}) was ${status === 'Approved' ? 'accepted' : 'rejected'}.`,
      module: 'leaves',
    });
    const year = Number(leave.startDate.slice(0, 4)) || Number(indiaToday().slice(0, 4));
    const balance = await this.leaves.listTypes(leave.companyId, leave.userId, year);
    return { message, leave, balance };
  }

  private async withBalance<T extends object>(actor: UserRecord, requestedUserId: string, year: string, page: T) {
    const balanceUserId = requestedUserId || (actor.role === 'ADMIN' ? '' : actor.id);
    if (!actor.companyId || !balanceUserId) return page;
    const balance = await this.leaves.listTypes(actor.companyId, balanceUserId, readYear(year));
    return { ...page, balance };
  }

  private async readable(actor: UserRecord, id: string) {
    const leave = await this.leaves.findOne(id);
    if (leave.companyId !== actor.companyId) throw new NotFoundException('Leave not found.');
    if (leave.userId === actor.id) return leave;
    if (!hasPermission(actor, 'leave.manage') && !hasPermission(actor, 'leave.apply.other')) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
    await this.visibleApplicant(actor, leave.userId);
    return leave;
  }

  private async visibleApplicant(actor: UserRecord, userId: string) {
    const applicant = await this.users.findOne(userId);
    if (applicant.companyId !== actor.companyId) throw new NotFoundException('User not found.');
    const allowed = actor.role === 'ADMIN'
      ? ['EMPLOYEE', 'HR', 'MANAGER', 'SUPERVISOR']
      : ['EMPLOYEE', 'MANAGER', 'SUPERVISOR'];
    if (!allowed.includes(applicant.role)) throw new ForbiddenException(ACCESS_DENIED);
    return applicant;
  }
}

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

function hasPermission(actor: UserRecord, key: string) {
  return roleHasPermission(actor, key);
}

function ownCompany(actor: UserRecord) {
  if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
  return actor.companyId;
}

function readDate(value: unknown, field: string) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new BadRequestException(`${field} must be YYYY-MM-DD.`);
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new BadRequestException(`${field} must be a real date.`);
  }
  return text;
}

function readDays(body: Record<string, unknown>): LeaveDay[] {
  if (Array.isArray(body.days) && body.days.length) {
    if (body.days.length > 31) throw new BadRequestException('A leave can cover at most 31 days.');
    const seen = new Set<string>();
    const days = body.days.map((item, index) => {
      if (!item || typeof item !== 'object') throw new BadRequestException(`days[${index}] is invalid.`);
      const row = item as Record<string, unknown>;
      const date = readDate(row.date, `days[${index}].date`);
      if (seen.has(date)) throw new BadRequestException(`${date} is repeated.`);
      seen.add(date);
      return { date, portion: readPortion(row.portion, index) };
    });
    days.sort((left, right) => left.date.localeCompare(right.date));
    return days;
  }
  const startDate = readDate(body.startDate, 'startDate');
  const endDate = readDate(body.endDate, 'endDate');
  if (endDate < startDate) throw new BadRequestException('endDate must be on or after startDate.');
  const days = eachLeaveDate(startDate, endDate).map((date) => ({ date, portion: 'Full Day' as const }));
  if (!days.length || days.length > 31) throw new BadRequestException('A leave can cover at most 31 days.');
  return days;
}

function readPortion(value: unknown, index: number): LeavePortion {
  const text = String(value || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  const match = LEAVE_PORTIONS.find((portion) => portion.toLowerCase() === text);
  if (!match) throw new BadRequestException(`days[${index}].portion must be First Half, Full Day, or Second Half.`);
  return match;
}

function readYear(value: string) {
  if (!value.trim()) return Number(indiaToday().slice(0, 4));
  const year = Number(value);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new BadRequestException('year is invalid.');
  return year;
}

function readStatus(value: string): LeaveStatus | undefined {
  const text = value.trim();
  if (!text) return undefined;
  if (!LEAVE_STATUSES.includes(text as LeaveStatus)) {
    throw new BadRequestException('status must be Pending, Approved, Rejected, or Cancelled.');
  }
  return text as LeaveStatus;
}

function optionalText(value: unknown, max: number) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  if (text.length > max) throw new BadRequestException(`reason must be ${max} characters or less.`);
  return text || null;
}
