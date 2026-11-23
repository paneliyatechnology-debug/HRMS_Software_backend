import { Body, Controller, ForbiddenException, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { TeamChatGateway } from '../chat/chat.gateway.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { assertResignationOffice, ResignationService } from './resignation.service.js';

@Controller('resignations')
@UseGuards(AccessTokenGuard)
export class ResignationController {
  constructor(
    private readonly resignations: ResignationService,
    private readonly gateway: TeamChatGateway,
  ) {}

  @Get()
  list(@Req() request: Request) {
    const actor = actorOf(request);
    if (!actor.companyId) return [];
    const office = actor.role === 'ADMIN' || actor.role === 'HR';
    return this.resignations.list(actor.companyId, actor.id, office);
  }

  @Post()
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    if (!actor.companyId) throw new ForbiddenException('Your account is not linked to a company.');
    const requestedId = String(body.employeeId || actor.id).trim();
    const userId = actor.role === 'ADMIN' || actor.role === 'HR' ? requestedId : actor.id;
    if (userId !== actor.id && actor.role !== 'ADMIN' && actor.role !== 'HR') {
      throw new ForbiddenException('You can only file your own resignation.');
    }
    const resignation = await this.resignations.create({
      companyId: actor.companyId,
      userId,
      reason: String(body.reason || ''),
      noticePeriodDays: Number(body.noticePeriodDays || 30),
    });
    const office = await this.resignations.officeIds(actor.companyId, actor.id);
    const userIds = userId === actor.id ? office : [...new Set([...office, userId])];
    if (userIds.length) {
      this.gateway.pushNotice({
        companyId: actor.companyId,
        userIds,
        kind: 'message',
        title: 'Resignation filed',
        message: `${resignation.employeeName} filed a resignation. Assign the notice period.`,
        module: 'resignations',
      });
    }
    return resignation;
  }

  @Patch(':id/notice')
  async assignNotice(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertResignationOffice(actor.role);
    const resignation = await this.resignations.assignNotice(actor.companyId || '', id, Number(body.noticePeriodDays));
    this.gateway.pushNotice({
      companyId: actor.companyId || '',
      userIds: [resignation.employeeId],
      kind: 'message',
      title: 'Notice period assigned',
      message: `Your notice period is ${resignation.noticePeriodDays} days. Last working day is ${resignation.lastWorkingDay}. All features stay open until that day. After that, only Attendance and Payroll remain.`,
      module: 'resignations',
    });
    return resignation;
  }

  @Patch(':id/clearance')
  updateClearance(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertResignationOffice(actor.role);
    const clearance = body.clearance && typeof body.clearance === 'object' ? body.clearance as Record<string, unknown> : body;
    return this.resignations.updateClearance(actor.companyId || '', id, clearance);
  }

  @Post(':id/approve')
  async approve(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertResignationOffice(actor.role);
    const name = String(body.actorName || `${actor.firstName} ${actor.lastName}`).trim();
    const resignation = await this.resignations.approve(actor.companyId || '', id, name || actor.role);
    this.gateway.pushNotice({
      companyId: actor.companyId || '',
      userIds: [resignation.employeeId],
      kind: 'message',
      title: 'Resignation approved',
      message: 'Your resignation is approved and the exit clearance is complete.',
      module: 'resignations',
    });
    return resignation;
  }
}

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}
