import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { indiaToday } from '../attendance/attendance.logic.js';
import { ACCESS_DENIED, assertAccess, hasPermission } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { LeaveService } from './leave.service.js';

@Controller('leave-types')
@UseGuards(AccessTokenGuard)
export class LeaveTypeController {
  constructor(private readonly leaves: LeaveService) {}

  @Post()
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertCanManageTypes(actor);
    const type = await this.leaves.createType(actor.companyId!, readTypeName(body.name), readYearlyDays(body, false) ?? null);
    return { message: 'Leave type created.', leaveType: type };
  }

  @Get()
  list(@Req() request: Request, @Query('year') year = '', @Query('userId') userId = '') {
    const actor = actorOf(request);
    assertCanReadTypes(actor);
    return this.leaves.listTypes(actor.companyId!, balanceUser(actor, userId), readYear(year));
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertCanManageTypes(actor);
    const type = await this.leaves.updateType(actor.companyId!, id, readTypeName(body.name), readYearlyDays(body, true));
    return { message: 'Leave type updated.', leaveType: type };
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    assertCanManageTypes(actor);
    await this.leaves.deleteType(actor.companyId!, id);
    return { message: 'Leave type deleted.' };
  }
}

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

function assertCanManageTypes(actor: UserRecord) {
  assertAccess(actor.role, 'leave.type.manage');
  if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
}

function assertCanReadTypes(actor: UserRecord) {
  assertAccess(actor.role, 'leave.type.manage', 'leave.apply', 'leave.apply.other');
  if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
}

function balanceUser(actor: UserRecord, userId: string) {
  const requested = userId.trim();
  if (!requested || requested === actor.id) return actor.id;
  if (!hasPermission(actor.role, 'leave.manage') && !hasPermission(actor.role, 'leave.apply.other')) {
    throw new ForbiddenException(ACCESS_DENIED);
  }
  return requested;
}

function readYear(value: string) {
  if (!value.trim()) return Number(indiaToday().slice(0, 4));
  const year = Number(value);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new BadRequestException('year is invalid.');
  return year;
}

function readYearlyDays(body: Record<string, unknown>, updating: boolean) {
  if (!Object.prototype.hasOwnProperty.call(body, 'daysPerYear')) return updating ? undefined : null;
  if (body.daysPerYear == null || body.daysPerYear === '') return null;
  const days = Number(body.daysPerYear);
  if (!Number.isInteger(days) || days < 0 || days > 366) {
    throw new BadRequestException('daysPerYear must be a whole number from 0 to 366, or empty for no yearly limit.');
  }
  return days;
}

function readTypeName(value: unknown) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw new BadRequestException('name must be 2 to 80 characters.');
  return name;
}
